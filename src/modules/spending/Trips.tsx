import { Fragment, useState, type FormEvent, type ReactNode } from 'react'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney } from '../../lib/money'
import { Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, Select, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { latestPath, MAX_BYTES, openFile, saveReceipt } from '../documents/api'
import {
  isAutoPersonal, isPersonalChoice, mileageAmount, parseMiles, personalChoices, rateLabel, resolvePayFrom,
  useFinancialAccounts, useMileageRates, useRemoveTripCost, useSaveTrip, useTrips, useVoidTrip,
  type TravelMode, type Trip, type TripCost, type TripCostInput, type TripCostKind, type TripInfo, type TripLeg, type TripPlace,
} from './api'
import { readTripReceipt, type TripReceiptRead } from './tripReceipt'

// ---------------------------------------------------------------------------
// Drafts and helpers
// ---------------------------------------------------------------------------
type LegDraft = { from: string; to: string; miles: string }
type DayDraft = { key: number; date: string; legs: LegDraft[] }
type Details = Record<string, string | boolean>
type CostDraft = {
  key: number; kind: TripCostKind; date: string; amount: string; account: string; vendor: string; description: string
  details: Details; receipt: File | null
}

/**
 * Where a trip is saved when it isn't a business's: the rental property keeps its
 * trips in its own tables (Patrick 2026-12-13, "same format as regular trips").
 */
export type TripStore = {
  owner: string
  save: (v: { trip: string | null; info: TripInfo; days: { date: string; legs: TripLeg[] }[]; items: (TripCostInput & { paid_with: string })[] }) => Promise<{ items: string[] }>
  saveReceipt: (itemId: string, file: File) => Promise<void>
  removeCost: (id: string) => void
  removing: boolean
  removeError: unknown
}

let nextKey = 1
const key = () => nextKey++
const blankLeg = (from = ''): LegDraft => ({ from, to: '', miles: '' })
const newDay = (date: string, from = ''): DayDraft => ({ key: key(), date, legs: [blankLeg(from)] })
const miles = (t: number) => (t / 10).toFixed(1)
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`)
  x.setDate(x.getDate() + n)
  return x.toLocaleDateString('en-CA')
}
const nightsBetween = (a: string, b: string) =>
  a && b && b > a ? Math.round((new Date(`${b}T12:00:00`).getTime() - new Date(`${a}T12:00:00`).getTime()) / 86400000) : 0
const cents = (s: string) => { try { const c = parseMoney(s); return c > 0n ? c : null } catch { return null } }

const modeLabel: Record<TravelMode, string> = { drive: 'Driving', fly: 'Flying', other: 'Other travel' }
const kindLabel: Record<TripCostKind, string> = { flight: 'Flight', lodging: 'Lodging', meal: 'Meal', ground: 'Getting around', other: 'Other' }
const groundTypes = [['rental', 'Rental car'], ['fuel', 'Fuel for the rental car'], ['parking', 'Parking or tolls'], ['rideshare', 'Taxi, rideshare or transit']] as const

const placeLabel = (p: TripPlace) => [p.city, p.region, p.country].map((x) => x?.trim()).filter(Boolean).join(', ')
const tripTitle = (t: Pick<Trip, 'name' | 'purpose'>) => t.name || t.purpose
const tripDates = (t: Pick<Trip, 'start_date' | 'end_date'>) =>
  t.start_date === t.end_date ? formatDate(t.start_date) : `${formatDate(t.start_date)} to ${formatDate(t.end_date)}`

function newCost(kind: TripCostKind, start: string, end: string, account: string): CostDraft {
  const base = { key: key(), kind, amount: '', account, vendor: '', description: '', receipt: null }
  switch (kind) {
    case 'flight': return { ...base, date: today(), details: { from: '', to: '', departs: start, returns: end > start ? end : '', confirmation: '' } }
    case 'lodging': return { ...base, date: end > start ? end : addDays(start, 1), details: { city: '', check_in: start, check_out: end > start ? end : addDays(start, 1) } }
    case 'meal': return { ...base, date: start, details: { with_client: false, who: '' } }
    case 'ground': return { ...base, date: start, details: { type: 'rental' } }
    default: return { ...base, date: start, details: {} }
  }
}

const str = (d: Details, k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
function describe(c: CostDraft): string {
  const d = c.details
  switch (c.kind) {
    case 'flight': {
      const route = [str(d, 'from'), str(d, 'to')].filter(Boolean).join(' to ')
      return `Flight${route ? ` ${route}` : ''}${str(d, 'returns') ? ' and back' : ''}`
    }
    case 'lodging': {
      const n = nightsBetween(str(d, 'check_in'), str(d, 'check_out'))
      return `Lodging${str(d, 'city') ? ` in ${str(d, 'city')}` : ''}${n ? ` (${n} night${n === 1 ? '' : 's'})` : ''}`
    }
    case 'meal': return `Meal${str(d, 'who') ? ` with ${str(d, 'who')}` : ''}`
    case 'ground': {
      if (d.type === 'rental') {
        const n = nightsBetween(str(d, 'pick_up'), str(d, 'drop_off'))
        return `Rental car${n ? ` (${n} day${n === 1 ? '' : 's'})` : ''}`
      }
      return groundTypes.find(([k]) => k === d.type)?.[1] ?? 'Getting around'
    }
    default: return c.description.trim() || 'Other trip cost'
  }
}
/** Fills a cost's blank fields from what its receipt says (Patrick 2026-12-13). */
function applyRead(c: CostDraft, r: TripReceiptRead): CostDraft {
  const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim())
  const details = { ...c.details }
  for (const [k, v] of Object.entries(r.details)) {
    // A receipt's own dates win over dates the form prefilled from the trip.
    if (v && (blank(details[k]) || /^\d{4}-\d{2}-\d{2}$/.test(String(details[k])))) details[k] = v
  }
  return {
    ...c, details,
    amount: c.amount.trim() ? c.amount : r.amount ?? '',
    date: r.date ?? c.date,
    vendor: c.vendor.trim() ? c.vendor : r.vendor,
    description: c.description.trim() ? c.description : r.description,
  }
}

const isBlankCost = (c: CostDraft) =>
  !c.amount.trim() && !c.vendor.trim() && !c.receipt && !c.description.trim() &&
  !str(c.details, 'from').trim() && !str(c.details, 'to').trim() && !str(c.details, 'city').trim() && !str(c.details, 'who').trim()
const isBlankDay = (d: DayDraft) => d.legs.every((l) => !l.miles.trim() && !l.to.trim())

/** Replaces values equal to `from` with `to` (keeps prefilled dates in step with the trip dates). */
const follow = <T,>(v: T, from: string, to: string): T => (v === from ? (to as T) : v)

// ---------------------------------------------------------------------------
// Trip builder
// ---------------------------------------------------------------------------
/**
 * Log a whole trip: its name, places and dates, how you got there, then every cost
 * inside it (drive days, flights, lodging, meals, getting around, anything else).
 * Opened with `trip` to add more to a trip already logged.
 */
export function TripBuilder({ defaultEntity, trip, store, onDone, onCancel }: {
  defaultEntity?: string; trip?: Trip; store?: TripStore; onDone: () => void; onCancel: () => void
}) {
  const entities = useEntities()
  const accounts = useFinancialAccounts()
  const rates = useMileageRates()
  const save = useSaveTrip()
  const removeCost = useRemoveTripCost()
  const start0 = trip?.start_date ?? today()
  const [mode, setMode] = useState<TravelMode | null>(trip?.travel_mode ?? null)
  const [f, setF] = useState({
    entity: trip?.entity_id ?? defaultEntity ?? '', name: trip?.name ?? '', purpose: trip?.purpose ?? '',
    start: start0, end: trip?.end_date ?? start0, metWith: trip?.met_with ?? '', discussed: trip?.discussed ?? '', treatment: 'due_to_owner',
  })
  const [places, setPlaces] = useState<TripPlace[]>(trip?.locations?.length ? trip.locations : [{ city: '', region: '', country: '' }])
  const [payWith, setPayWith] = useState(() => (store ? (isPersonalChoice(PAY_DEFAULT()) ? PAY_DEFAULT() : personalChoices[1][0]) : PAY_DEFAULT()))
  const [days, setDays] = useState<DayDraft[]>([])
  const [costs, setCosts] = useState<CostDraft[]>([])
  const [rental, setRental] = useState<'yes' | 'no' | null>(null)
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)

  const name = (id: string | null) => entities.data?.find((e) => e.id === id)?.legal_name ?? 'Personal'
  const payOptions = store ? personalChoices : [['', 'Choose…'] as const, ...personalChoices, ...(accounts.data ?? []).filter((a) => a.is_active && !isAutoPersonal(a))
    .map((a) => [a.id, `${a.nickname}${a.mask ? ` ··${a.mask}` : ''} (${name(a.entity_id)})`] as const)]
  const isPersonal = (v: string) => isPersonalChoice(v) || accounts.data?.find((a) => a.id === v)?.ownership === 'personal'

  // Mileage for each drive day at its year's rate.
  const rateFor = (date: string) => rates.data?.find((r) => r.year === Number(date.slice(0, 4)))
  const dayCalc = days.map((d) => {
    const parsed = d.legs.map((l) => parseMiles(l.miles))
    const m = parsed.every((x) => x !== null) ? parsed.reduce<number>((t, x) => t + (x ?? 0), 0) : null
    const rate = d.date ? rateFor(d.date) : undefined
    return { parsed, miles: m, amount: m !== null && rate ? mileageAmount(m, rate.rate_tenth_cents) : null }
  })
  const liveDays = days.filter((d) => !isBlankDay(d))
  const liveCosts = costs.filter((c) => !isBlankCost(c))
  const newTotal = days.reduce((t, d, i) => t + (isBlankDay(d) ? 0n : dayCalc[i].amount ?? 0n), 0n)
    + liveCosts.reduce((t, c) => t + (cents(c.amount) ?? 0n), 0n)
  const showTreatment = !store && (liveDays.length > 0 || liveCosts.some((c) => isPersonal(c.account)))

  function chooseMode(m: TravelMode) {
    setMode(m)
    if (trip) return
    if (m === 'drive' && days.length === 0) setDays(f.end > f.start ? [newDay(f.start), newDay(f.end)] : [newDay(f.start)])
    if (m === 'fly' && !costs.some((c) => c.kind === 'flight')) setCosts([newCost('flight', f.start, f.end, payWith), ...costs])
  }
  function setDates(start: string, end: string) {
    if (!start) return setF({ ...f, start })
    if (end < start) end = start
    const was = { start: f.start, end: f.end }
    setF({ ...f, start, end })
    // Prefilled dates follow the trip's dates; dates typed in by hand stay put.
    const prefEnd = (a: string, b: string) => (b > a ? b : '')
    const prefOut = (a: string, b: string) => (b > a ? b : addDays(a, 1))
    const move = (v: string, field = '') => {
      if (field === 'returns') return v === prefEnd(was.start, was.end) ? prefEnd(start, end) : v
      if (field === 'check_out' || field === 'drop_off') return v === prefOut(was.start, was.end) ? prefOut(start, end) : v
      if (v === was.start) return start
      if (was.end !== was.start && v === was.end) return end
      return v
    }
    setDays(days.map((d) => ({ ...d, date: move(d.date) })))
    setCosts(costs.map((c) => ({
      ...c, date: c.kind === 'flight' ? c.date : move(c.date, c.kind === 'lodging' || (c.kind === 'ground' && (c.details.type === 'rental' || c.details.type === 'fuel')) ? 'check_out' : ''),
      details: Object.fromEntries(Object.entries(c.details).map(([k, v]) => [k, typeof v === 'string' && (v || k === 'returns') ? move(v, k) : v])),
    })))
    // A drive that now spans several days gets its last day too.
    if (mode === 'drive' && !trip && days.length === 1 && end > start && was.end === was.start) setDays([{ ...days[0], date: start }, newDay(end)])
  }
  const changePayWith = (v: string) => {
    setCosts(costs.map((c) => ({ ...c, account: follow(c.account, payWith, v) })))
    setPayWith(v)
    localStorage.setItem(PAY_KEY, v)
  }
  const addCost = (kind: TripCostKind) => setCosts([...costs, newCost(kind, f.start, f.end, payWith)])
  const [scanning, setScanning] = useState('')
  /** Reads several receipts and adds a cost for each, in the right section with its fields filled. */
  async function scanReceipts(files: File[]) {
    const added: CostDraft[] = []
    // If the reader can't load, the receipts are still added, just not filled in.
    const ocr = await import('./ocr').catch(() => null)
    for (const [i, file] of files.entries()) {
      setScanning(`Reading receipt ${i + 1} of ${files.length}…`)
      let read: TripReceiptRead | null = null
      if (ocr && file.size <= MAX_BYTES) { try { read = readTripReceipt(await ocr.extractReceiptText(file, () => {}, () => {})) } catch { read = null } }
      const kind = read?.kind ?? 'other'
      const fresh = newCost(kind, f.start, f.end, payWith)
      // What kind of ground cost it is comes from the receipt (gas, rental car, parking...).
      const base = read?.details.type ? { ...fresh, details: { ...fresh.details, type: read.details.type } } : fresh
      added.push(read ? { ...applyRead(base, read), receipt: file } : { ...base, receipt: file })
    }
    setScanning('')
    setCosts((cs) => [...cs, ...added])
  }
  /** "Add the drive back": same day, next day or a date picked (Patrick 2026-12-13). */
  const [returnFrom, setReturnFrom] = useState<{ day: number; date: string } | null>(null)
  function addReturn(dayKey: number, when: string) {
    const day = days.find((d) => d.key === dayKey)
    if (!day || !when) return
    const legs = day.legs
    const back: LegDraft = { from: legs[legs.length - 1].to, to: legs[0].from, miles: '' }
    // Same route back: the miles are usually the same as the drive there.
    const out = legs.map((l) => parseMiles(l.miles))
    if (out.every((x) => x !== null)) back.miles = miles(out.reduce<number>((t, x) => t + (x ?? 0), 0))
    if (when === day.date) {
      setDays(days.map((d) => (d.key === dayKey ? { ...d, legs: [...d.legs, back] } : d)))
    } else {
      const there = days.find((d) => d.date === when) ?? days.find((d) => d.key !== dayKey && isBlankDay(d))
      if (there) {
        const keep = there.legs.filter((l) => l.from.trim() || l.to.trim() || l.miles.trim())
        setDays(days.map((d) => (d.key === there.key ? { ...d, date: when, legs: [...keep, back] } : d)).sort((a, b) => a.date.localeCompare(b.date)))
      } else {
        setDays([...days, { key: key(), date: when, legs: [back] }].sort((a, b) => a.date.localeCompare(b.date)))
      }
      if (when > f.end) setF({ ...f, end: when })
    }
    setReturnFrom(null)
  }
  const addRental = () => {
    const end = f.end > f.start ? f.end : addDays(f.start, 1)
    const car = newCost('ground', f.start, f.end, payWith)
    const gas = newCost('ground', f.start, f.end, payWith)
    setCosts([...costs, { ...car, date: end, details: { type: 'rental', pick_up: f.start, drop_off: end } }, { ...gas, date: end, details: { type: 'fuel' } }])
    setRental('yes')
  }
  const hasRental = costs.some((c) => c.kind === 'ground' && c.details.type === 'rental') || !!trip?.items.some((c) => c.kind === 'ground' && c.details?.type === 'rental')
  const setCost = (k: number, patch: Partial<CostDraft>) => setCosts(costs.map((c) => (c.key === k ? { ...c, ...patch } : c)))
  const addDay = () => {
    const last = days[days.length - 1]
    let date = last ? addDays(last.date, 1) : f.start
    if (date > f.end) date = ''
    const legs = last?.legs ?? []
    setDays([...days, newDay(date, legs[legs.length - 1]?.to ?? '')])
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem(''); setError(null)
    if (!mode) return
    if (f.end < f.start) return setProblem('The trip has to end on or after the day it starts.')
    const sorted = [...liveDays].sort((a, b) => a.date.localeCompare(b.date))
    if (sorted.some((d) => !d.date || d.date < f.start || d.date > f.end)) return setProblem('Each drive day has to fall within the trip dates.')
    if (new Set(sorted.map((d) => d.date)).size !== sorted.length) return setProblem('Each drive day can only be listed once. Add more legs to that day instead.')
    for (const d of sorted) {
      const i = days.indexOf(d)
      if (d.legs.some((l, k) => !l.from.trim() || !l.to.trim() || dayCalc[i].parsed[k] === null))
        return setProblem('Each drive leg needs a start, an end and its miles (like 12.4). Clear a day to leave it out.')
    }
    const missing = [...new Set(sorted.filter((d) => !rateFor(d.date)).map((d) => d.date.slice(0, 4)))]
    if (missing.length) return setProblem(`No mileage rate is set for ${missing.join(' and ')}. Add it under Settings.`)
    for (const c of liveCosts) {
      if (!cents(c.amount)) return setProblem(`${describe(c)}: enter the amount, like 249.00. Clear the row to leave it out for now.`)
      if (!c.date) return setProblem(`${describe(c)}: enter the date it was charged.`)
      if (!c.account) return setProblem(`${describe(c)}: choose what it was paid with.`)
      if (c.receipt && c.receipt.size > MAX_BYTES) return setProblem(`${describe(c)}: the receipt is over 50 MB.`)
    }
    setSaving(true)
    try {
      const resolved = new Map<string, string>()
      for (const v of new Set(liveCosts.map((c) => c.account))) resolved.set(v, store ? v : await resolvePayFrom(v, accounts.data ?? []))
      const items: TripCostInput[] = liveCosts.map((c) => ({
        kind: c.kind, date: c.date, amount_minor: cents(c.amount)!.toString(), account: resolved.get(c.account)!,
        vendor: c.vendor.trim() || null, description: describe(c),
        details: Object.fromEntries(Object.entries(c.details).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
      }))
      const info: TripInfo = {
          name: f.name.trim(), purpose: f.purpose.trim(), start: f.start, end: f.end, mode, met_with: f.metWith.trim(), discussed: f.discussed.trim(),
          locations: places.map((p) => ({ city: p.city.trim(), region: p.region.trim(), country: p.country.trim() })).filter((p) => placeLabel(p)),
      }
      const dayRows = sorted.map((d) => {
        const i = days.indexOf(d)
        return { date: d.date, legs: d.legs.map((l, k): TripLeg => ({ from: l.from.trim(), to: l.to.trim(), miles_tenths: dayCalc[i].parsed[k]! })) }
      })
      const result = store
        ? await store.save({ trip: trip?.id ?? null, info, days: dayRows,
            items: items.map((it, i) => ({ ...it, paid_with: payOptions.find(([v]) => v === liveCosts[i].account)?.[1] ?? '' })) })
        : await save.mutateAsync({ trip: trip?.id ?? null, entity: f.entity, ownerTreatment: f.treatment, info, days: dayRows, items })
      // The trip is saved; receipts follow, one per cost.
      try {
        for (const [i, c] of liveCosts.entries()) {
          if (c.receipt && store) await store.saveReceipt(result.items[i], c.receipt)
          else if (c.receipt) await saveReceipt(f.entity, result.items[i], c.receipt, `Receipt: ${c.vendor.trim() || describe(c)}`, c.date)
        }
      } catch (err) {
        setReceiptError(err)
        return
      }
      onDone()
    } catch (err) {
      setError(err)
    } finally {
      setSaving(false)
    }
  }

  if (!mode) {
    return (
      <div>
        <p className="mb-4 text-sm text-muted">How are you getting there? You can add any other kind of travel to the trip as you go.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {([['drive', 'Driving', 'My own vehicle. Mileage at the IRS rate, by day and leg.'],
             ['fly', 'Flying', 'Flights, then lodging, meals and getting around.'],
             ['other', 'Something else', 'Train, bus, rental car or a mix.']] as const).map(([m, title, text]) => (
            <button key={m} type="button" onClick={() => chooseMode(m)}
              className="rounded-xl border border-line bg-page p-4 text-left transition hover:border-accent hover:bg-accent-soft">
              <span className="block font-medium">{title}</span>
              <span className="mt-1 block text-sm text-muted">{text}</span>
            </button>
          ))}
        </div>
        <div className="mt-6 flex justify-end"><Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button></div>
      </div>
    )
  }

  const flights = costs.filter((c) => c.kind === 'flight')
  const existing = trip ? [...trip.days.map((d) => ({ d })), ...trip.items.map((c) => ({ c }))] : []
  const costRows = (kind: TripCostKind) => costs.filter((c) => c.kind === kind).map((c) => (
    <CostRow key={c.key} c={c} payOptions={payOptions} onChange={(p) => setCost(c.key, p)} onRemove={() => setCosts(costs.filter((x) => x.key !== c.key))} />
  ))

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex w-fit gap-1 rounded-xl bg-stone-100 p-1 text-sm">
          {(['drive', 'fly', 'other'] as const).map((m) => (
            <button key={m} type="button" onClick={() => chooseMode(m)}
              className={`rounded-lg px-4 py-1.5 ${mode === m ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{modeLabel[m]}</button>
          ))}
        </div>
        <span className="text-xs text-muted">How you mainly got there. Anything can be added below either way.</span>
      </div>

      <Section title="The trip">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Trip name"><Input required value={f.name} placeholder={store ? 'Fix the fence' : 'Austin publisher meetings'} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Whose trip is this?">
            {store ? <Input value={store.owner} disabled readOnly /> : (
              <Select required value={f.entity} disabled={!!trip} onChange={(e) => setF({ ...f, entity: e.target.value })}
                options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
            )}
          </Field>
          <Field label="Trip starts"><Input type="date" required value={f.start} onChange={(e) => setDates(e.target.value, f.end)} /></Field>
          <Field label="Trip ends"><Input type="date" required min={f.start} value={f.end} onChange={(e) => setDates(f.start, e.target.value)} /></Field>
        </div>
        <Field label={store ? 'Purpose' : 'Business purpose'}><Input required value={f.purpose} placeholder={store ? 'Repairs, yard work, tenant turnover, inspection' : 'Meet the publisher and review the build'} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
        <div>
          <p className="mb-1 text-sm font-medium">Places</p>
          <div className="space-y-2">
            {places.map((p, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1fr_1.5rem] items-center gap-2">
                <Input aria-label={`Place ${i + 1} city`} placeholder="City" value={p.city} onChange={(e) => setPlaces(places.map((x, j) => (j === i ? { ...x, city: e.target.value } : x)))} />
                <Input aria-label={`Place ${i + 1} state`} placeholder="State or region" value={p.region} onChange={(e) => setPlaces(places.map((x, j) => (j === i ? { ...x, region: e.target.value } : x)))} />
                <Input aria-label={`Place ${i + 1} country`} placeholder="Country (if not US)" value={p.country} onChange={(e) => setPlaces(places.map((x, j) => (j === i ? { ...x, country: e.target.value } : x)))} />
                {places.length > 1
                  ? <button type="button" aria-label={`Remove place ${i + 1}`} className="text-muted hover:text-problem" onClick={() => setPlaces(places.filter((_, j) => j !== i))}>✕</button>
                  : <span />}
              </div>
            ))}
          </div>
          <button type="button" className="mt-2 text-sm text-accent" onClick={() => setPlaces([...places, { city: '', region: '', country: '' }])}>+ Add a place</button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={store ? 'Who you met (contractors, tenant)' : 'Who you met with'}><Input value={f.metWith} placeholder="Names and companies" onChange={(e) => setF({ ...f, metWith: e.target.value })} /></Field>
          <Field label="Usually paid with" hint="New costs start with this. Change any one below.">
            <Select value={payWith} onChange={(e) => changePayWith(e.target.value)} options={payOptions} />
          </Field>
        </div>
        <Field label={store ? 'What was done' : 'What was discussed'}><TextArea rows={2} value={f.discussed} onChange={(e) => setF({ ...f, discussed: e.target.value })} /></Field>
      </Section>

      {existing.length > 0 && trip && <ExistingCosts trip={trip} busy={store ? store.removing : removeCost.isPending} onRemove={(id) => {
        if (confirm('Remove this cost from the trip? Its expense is voided; nothing is deleted.')) { if (store) store.removeCost(id); else removeCost.mutate(id) }
      }} />}
      <ErrorNote error={store ? store.removeError : removeCost.error} />

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line bg-page px-4 py-3 text-sm">
        <span className="flex-1"><span className="font-medium">Have receipts?</span> <span className="text-muted">Add them all at once: each is read on this device and
          lands in the right section (lodging, meals, gas, flights...) with its amount, dates and vendor filled in. Check them before saving.</span></span>
        {scanning ? <span className="text-muted">{scanning}</span> : (
          <label className="cursor-pointer rounded-lg bg-accent-soft px-3 py-2 font-medium text-accent hover:bg-accent/15">
            Scan receipts
            <input type="file" multiple accept="image/*,application/pdf" className="sr-only"
              onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ''; if (fs.length) void scanReceipts(fs) }} />
          </label>
        )}
      </div>
      {returnFrom && (() => {
        const d = days.find((x) => x.key === returnFrom.day)
        if (!d) return null
        const next = addDays(d.date || f.start, 1)
        return (
          <Dialog open title={`Drive back to ${d.legs[0]?.from.trim() || 'the start'}`} onClose={() => setReturnFrom(null)}>
            <p className="mb-4 text-sm text-muted">When did you drive back?</p>
            <div className="grid gap-2 sm:grid-cols-3">
              <Button type="button" variant="secondary" onClick={() => addReturn(d.key, d.date)}>Same day<span className="block text-xs font-normal text-muted">{formatDate(d.date)}</span></Button>
              <Button type="button" variant="secondary" onClick={() => addReturn(d.key, next)}>Next day<span className="block text-xs font-normal text-muted">{formatDate(next)}</span></Button>
              <div className="rounded-lg border border-line p-2">
                <p className="mb-1 text-sm font-medium">Custom</p>
                <Input type="date" min={d.date} value={returnFrom.date} onChange={(e) => setReturnFrom({ ...returnFrom, date: e.target.value })} />
                <Button type="button" className="mt-2 w-full" disabled={!returnFrom.date || returnFrom.date < d.date} onClick={() => addReturn(d.key, returnFrom.date)}>Use this date</Button>
              </div>
            </div>
            <p className="mt-3 text-xs text-muted">A later date gets its own drive day{returnFrom.date > f.end || next > f.end ? ', and the trip end date moves to match' : ''}.</p>
          </Dialog>
        )
      })()}

      <p className="text-xs text-muted">Leave anything you don't have yet blank. You can add to this trip later from {store ? 'the trip list' : "its business's Cash Flow tab"}.</p>

      {(mode === 'fly' || flights.length > 0) && (
        <Section title="Flights" add={['+ Add a flight', () => addCost('flight')]}>{costRows('flight')}</Section>
      )}
      {(mode === 'drive' || days.length > 0) && (
        <Section title="Drive days" hint="Days you drove your own vehicle, with the legs driven each day. Expensed at the mileage rate."
          add={['+ Add a drive day', addDay]}>
          {days.map((d, i) => (
            <DriveDayEditor key={d.key} day={d} index={i} start={f.start} end={f.end} calc={dayCalc[i]}
              onReturn={() => setReturnFrom({ day: d.key, date: addDays(d.date || f.start, 1) })}
              onChange={(p) => setDays(days.map((x) => (x.key === d.key ? { ...x, ...p } : x)))}
              onRemove={() => setDays(days.filter((x) => x.key !== d.key))} />
          ))}
        </Section>
      )}
      <Section title="Lodging" add={['+ Add a stay', () => addCost('lodging')]}>{costRows('lodging')}</Section>
      <Section title="Meals" add={['+ Add a meal', () => addCost('meal')]}>{costRows('meal')}</Section>
      <Section title="Getting around" hint="Rental cars, fuel, parking, tolls, taxis, rideshare and transit."
        add={['+ Add', () => addCost('ground')]}>
        {mode === 'fly' && rental === null && !hasRental && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-accent-soft px-3 py-2 text-sm">
            <span className="flex-1 font-medium text-accent">Will you rent a car on this trip?</span>
            <Button type="button" onClick={addRental}>Yes, add the rental and its gas</Button>
            <Button type="button" variant="secondary" onClick={() => setRental('no')}>No</Button>
          </div>
        )}
        {costRows('ground')}
      </Section>
      <Section title="Other costs" hint="Baggage fees, conference passes, wifi, anything else on the trip."
        add={['+ Add', () => addCost('other')]}>{costRows('other')}</Section>
      {((mode !== 'fly' && flights.length === 0) || (mode !== 'drive' && days.length === 0)) && (
        <div className="flex gap-4 text-sm">
          {mode !== 'fly' && flights.length === 0 && <button type="button" className="text-accent" onClick={() => addCost('flight')}>+ Add a flight</button>}
          {mode !== 'drive' && days.length === 0 && <button type="button" className="text-accent" onClick={addDay}>+ Add a drive day (mileage)</button>}
        </div>
      )}

      {showTreatment && (
        <Field label="You paid some of this personally. How should the business record it?" hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
          <Select value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value })}
            options={[['due_to_owner', 'Owed back to me (reimbursement)'], ['contribution', 'Owner contribution (money put into the business)']]} />
        </Field>
      )}
      {problem && <p className="text-sm text-problem">{problem}</p>}
      <ErrorNote error={error} />
      {receiptError != null && (
        <div className="rounded-lg bg-attention-soft px-3 py-2 text-sm">
          The trip was saved, but a receipt could not be stored. You can add it from the expense list. <ErrorNote error={receiptError} />
        </div>
      )}
      <DialogFooter>
        <span className="mr-auto self-center text-sm text-muted tabular">
          {trip ? 'Adding ' : 'Trip total '}<strong className="text-ink">{formatMoney(newTotal)}</strong>
          {trip && <> to {formatMoney(BigInt(trip.amount_minor))} already logged</>}
        </span>
        <Button type="button" variant="secondary" onClick={receiptError != null ? onDone : onCancel}>{receiptError != null ? 'Close' : 'Cancel'}</Button>
        <Button type="submit" disabled={saving || receiptError != null}>{saving ? 'Saving…' : trip ? 'Save changes' : 'Save trip'}</Button>
      </DialogFooter>
    </form>
  )
}

const PAY_KEY = 'cc.trip.payWith'
const PAY_DEFAULT = () => localStorage.getItem(PAY_KEY) ?? ''

function Section({ title, hint, add, children }: { title: string; hint?: string; add?: [string, () => void]; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-line pb-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {add && <button type="button" className="text-sm text-accent" onClick={add[1]}>{add[0]}</button>}
      </div>
      {hint && <p className="mb-2 text-xs text-muted">{hint}</p>}
      <div className="space-y-3">{children}</div>
    </section>
  )
}

function CostRow({ c, payOptions, onChange, onRemove }: {
  c: CostDraft; payOptions: readonly (readonly [string, string])[]; onChange: (p: Partial<CostDraft>) => void; onRemove: () => void
}) {
  const d = c.details
  const set = (k: string, v: string | boolean) => onChange({ details: { ...d, [k]: v } })
  const txt = (k: string, label: string, placeholder = '', type = 'text') => (
    <Field label={label}><Input type={type} value={str(d, k)} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} /></Field>
  )
  const amount = (label: string) => (
    <Field label={label}><Input inputMode="decimal" placeholder="0.00" value={c.amount} onChange={(e) => onChange({ amount: e.target.value })} /></Field>
  )
  const vendor = (label: string, placeholder = '') => (
    <Field label={label}><Input value={c.vendor} placeholder={placeholder} onChange={(e) => onChange({ vendor: e.target.value })} /></Field>
  )
  const charged = (label = 'Charged on') => (
    <Field label={label}><Input type="date" value={c.date} onChange={(e) => onChange({ date: e.target.value })} /></Field>
  )
  const nights = nightsBetween(str(d, 'check_in'), str(d, 'check_out'))
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {c.kind === 'flight' && <>
          {vendor('Airline', 'Delta')}
          {txt('from', 'From (airport)', 'DEN')}
          {txt('to', 'To (airport)', 'AUS')}
          {txt('departs', 'Departs', '', 'date')}
          {txt('returns', 'Returns (round trip)', '', 'date')}
          {txt('confirmation', 'Flight or confirmation no.', 'Optional')}
          {amount('Price')}
          {charged('Booked on')}
        </>}
        {c.kind === 'lodging' && <>
          {vendor('Where', 'Hotel or rental name')}
          {txt('city', 'City')}
          <Field label="Nights"><p className="py-2 text-sm text-muted tabular">{nights || '—'}</p></Field>
          {txt('check_in', 'Check in', '', 'date')}
          {txt('check_out', 'Check out', '', 'date')}
          {amount('Total')}
          {charged()}
        </>}
        {c.kind === 'meal' && <>
          {charged('Date')}
          {vendor('Where', 'Restaurant')}
          {amount('Amount')}
          <label className="flex items-center gap-2 text-sm sm:col-span-1 sm:self-end sm:pb-2">
            <input type="checkbox" checked={d.with_client === true} onChange={(e) => set('with_client', e.target.checked)} />
            With a client or partner
          </label>
          {txt('who', 'With whom', 'Optional')}
        </>}
        {c.kind === 'ground' && <>
          <Field label="What">
            <Select value={str(d, 'type')} onChange={(e) => set('type', e.target.value)} options={groundTypes} />
          </Field>
          {vendor(d.type === 'fuel' ? 'Station' : 'Company', d.type === 'rental' ? 'Hertz, Enterprise…' : d.type === 'fuel' ? 'Optional' : 'Uber, airport parking…')}
          {amount(d.type === 'rental' ? 'Rental total' : d.type === 'fuel' ? 'Gas total' : 'Amount')}
          {d.type === 'rental' && <>{txt('pick_up', 'Pick up', '', 'date')}{txt('drop_off', 'Drop off', '', 'date')}</>}
          {charged(d.type === 'rental' || d.type === 'fuel' ? 'Charged on' : 'Date')}
        </>}
        {c.kind === 'other' && <>
          <Field label="What"><Input value={c.description} placeholder="Conference pass" onChange={(e) => onChange({ description: e.target.value })} /></Field>
          {vendor('Vendor')}
          {amount('Amount')}
          {charged('Date')}
        </>}
        <Field label="Paid with"><Select value={c.account} onChange={(e) => onChange({ account: e.target.value })} options={payOptions} /></Field>
      </div>
      <div className="mt-2 flex items-center gap-4 text-sm">
        <CostReceipt file={c.receipt} kind={c.kind} onFile={(file, read) => onChange(read ? { ...applyRead({ ...c, receipt: file }, read), receipt: file } : { receipt: file })} />
        <button type="button" className="ml-auto text-muted hover:text-problem" onClick={onRemove}>Remove</button>
      </div>
    </div>
  )
}

/** A small receipt picker for one trip cost; reads it in the browser and fills the cost's blank fields. */
function CostReceipt({ file, kind, onFile }: { file: File | null; kind: TripCostKind; onFile: (f: File | null, read?: TripReceiptRead) => void }) {
  const [reading, setReading] = useState(false)
  async function pick(f: File | null) {
    onFile(f)
    if (!f || f.size > MAX_BYTES) return
    setReading(true)
    try {
      const { extractReceiptText } = await import('./ocr')
      onFile(f, readTripReceipt(await extractReceiptText(f, () => {}, () => {}), kind))
    } catch { /* the file is still kept */ } finally { setReading(false) }
  }
  return file ? (
    <span className="flex min-w-0 items-center gap-2">
      <span className="truncate">📎 {file.name}</span>
      {reading && <span className="text-xs text-muted">reading…</span>}
      <button type="button" className="text-muted hover:text-ink" onClick={() => onFile(null)}>✕</button>
    </span>
  ) : (
    <label className="cursor-pointer text-accent">
      + Attach receipt
      <input type="file" accept="image/*,application/pdf" capture="environment" className="sr-only" onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
    </label>
  )
}

function DriveDayEditor({ day, index, start, end, calc, onChange, onRemove, onReturn }: {
  day: DayDraft; index: number; start: string; end: string; calc: { miles: number | null; amount: bigint | null }
  onChange: (p: Partial<DayDraft>) => void; onRemove: () => void; onReturn?: () => void
}) {
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="mb-2 flex items-center gap-3">
        <Input type="date" aria-label={`Drive day ${index + 1} date`} className="max-w-44" min={start} max={onReturn ? undefined : end} value={day.date}
          onChange={(e) => onChange({ date: e.target.value })} />
        <span className="text-sm text-muted tabular">
          {calc.miles !== null && `${miles(calc.miles)} mi`}{calc.amount !== null && ` · ${formatMoney(calc.amount)}`}
        </span>
        <button type="button" className="ml-auto text-sm text-muted hover:text-problem" onClick={onRemove}>Remove</button>
      </div>
      <LegsEditor legs={day.legs} label={`Day ${index + 1}`} onChange={(legs) => onChange({ legs })} onReturn={onReturn} />
    </div>
  )
}

function LegsEditor({ legs, label, onChange, onReturn }: { legs: LegDraft[]; label: string; onChange: (legs: LegDraft[]) => void; onReturn?: () => void }) {
  const setLeg = (k: number, p: Partial<LegDraft>) => onChange(legs.map((l, j) => (j === k ? { ...l, ...p } : l)))
  const last = legs[legs.length - 1]
  return (
    <>
      <div className="space-y-2">
        {legs.map((l, k) => (
          <div key={k} className="grid grid-cols-[1fr_1fr_6rem_1.5rem] items-center gap-2">
            <Input aria-label={`${label} leg ${k + 1} from`} placeholder="From" value={l.from} onChange={(e) => setLeg(k, { from: e.target.value })} />
            <Input aria-label={`${label} leg ${k + 1} to`} placeholder="To" value={l.to} onChange={(e) => setLeg(k, { to: e.target.value })} />
            <Input aria-label={`${label} leg ${k + 1} miles`} placeholder="Miles" inputMode="decimal" value={l.miles} onChange={(e) => setLeg(k, { miles: e.target.value })} />
            {legs.length > 1
              ? <button type="button" aria-label={`Remove ${label} leg ${k + 1}`} className="text-muted hover:text-problem" onClick={() => onChange(legs.filter((_, j) => j !== k))}>✕</button>
              : <span />}
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-sm">
        <button type="button" className="text-accent" onClick={() => onChange([...legs, blankLeg(last?.to ?? '')])}>+ Add a leg</button>
        {legs[0]?.from.trim() && (
          <button type="button" className="text-accent" onClick={() => (onReturn ? onReturn() : onChange([...legs, { from: last.to, to: legs[0].from, miles: '' }]))}>
            + Add the drive back to {legs[0].from.trim()}
          </button>
        )}
      </div>
    </>
  )
}

function costLine(c: TripCost) {
  const d = c.details ?? {}
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
  if (c.kind === 'flight') {
    const when = [s('departs') && `departs ${formatDate(s('departs'))}`, s('returns') && `returns ${formatDate(s('returns'))}`].filter(Boolean).join(', ')
    const route = [s('from'), s('to')].filter(Boolean).join(' to ') + (s('returns') ? ' and back' : '')
    return [route, c.vendor, when].filter(Boolean).join(' · ')
  }
  if (c.kind === 'lodging') {
    return `${c.vendor ?? 'Lodging'}${s('city') ? `, ${s('city')}` : ''}${s('check_in') ? ` · ${formatDate(s('check_in'))} to ${formatDate(s('check_out'))}` : ''}`
  }
  const what = c.kind === 'meal' ? c.description.replace(/^Meal\s*/, '') : c.kind === 'other' || c.kind === 'ground' ? c.description : ''
  return [what, c.vendor].filter(Boolean).join(' · ')
}

function ExistingCosts({ trip, busy, onRemove }: { trip: Trip; busy: boolean; onRemove: (detail: string) => void }) {
  return (
    <Section title="Already on this trip">
      <ul className="divide-y divide-line rounded-lg border border-line text-sm">
        {trip.days.map((d) => (
          <li key={d.expense_detail_id} className="flex items-center gap-3 px-3 py-2">
            <span className="w-24 shrink-0 text-muted">{formatDate(d.date)}</span>
            <span className="flex-1">Drive: {d.legs.map((l) => l.from).concat(d.legs[d.legs.length - 1]?.to ?? []).join(' → ')} ({miles(d.miles_tenths)} mi)</span>
            <span className="tabular">{formatMoney(BigInt(d.amount_minor))}</span>
            <button type="button" disabled={busy} className="text-muted hover:text-problem" onClick={() => onRemove(d.expense_detail_id)}>Remove</button>
          </li>
        ))}
        {trip.items.map((c) => (
          <li key={c.expense_detail_id} className="flex items-center gap-3 px-3 py-2">
            <span className="w-24 shrink-0 text-muted">{formatDate(c.date)}</span>
            <span className="flex-1">{c.kind === 'ground' || c.kind === 'other' ? costLine(c) : `${kindLabel[c.kind]}: ${costLine(c)}`}</span>
            <span className="tabular">{formatMoney(BigInt(c.amount_minor))}</span>
            <button type="button" disabled={busy} className="text-muted hover:text-problem" onClick={() => onRemove(c.expense_detail_id)}>Remove</button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// One-off mileage (a single drive, no trip around it)
// ---------------------------------------------------------------------------
export function MileageForm({ defaultEntity, onDone, onCancel }: { defaultEntity?: string; onDone: () => void; onCancel: () => void }) {
  const entities = useEntities()
  const rates = useMileageRates()
  const save = useSaveTrip()
  const [f, setF] = useState({ entity: defaultEntity ?? '', date: today(), purpose: '', metWith: '', treatment: 'due_to_owner' })
  const [legs, setLegs] = useState<LegDraft[]>([blankLeg()])
  const [problem, setProblem] = useState('')
  const parsed = legs.map((l) => parseMiles(l.miles))
  const total = parsed.every((x) => x !== null) ? parsed.reduce<number>((t, x) => t + (x ?? 0), 0) : null
  const rate = rates.data?.find((r) => r.year === Number(f.date.slice(0, 4)))

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    if (legs.some((l, k) => !l.from.trim() || !l.to.trim() || parsed[k] === null)) return setProblem('Each leg needs a start, an end and its miles (like 12.4).')
    if (!rate) return setProblem(`No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`)
    await save.mutateAsync({
      trip: null, entity: f.entity, ownerTreatment: f.treatment, items: [],
      info: { name: '', purpose: f.purpose.trim(), start: f.date, end: f.date, mode: 'drive', locations: [], met_with: f.metWith.trim(), discussed: '' },
      days: [{ date: f.date, legs: legs.map((l, k) => ({ from: l.from.trim(), to: l.to.trim(), miles_tenths: parsed[k]! })) }],
    })
    onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Whose trip is this?">
          <Select required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}
            options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
        </Field>
        <Field label="Date"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
      <Field label="Business purpose"><Input required value={f.purpose} placeholder="Supply run for the booth" onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      <Field label="Who you met with"><Input value={f.metWith} placeholder="Optional" onChange={(e) => setF({ ...f, metWith: e.target.value })} /></Field>
      <div>
        <p className="mb-2 text-sm font-medium">Legs driven</p>
        <LegsEditor legs={legs} label="Drive" onChange={setLegs} />
      </div>
      <p className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
        {!rate ? `No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`
          : total ? <>{miles(total)} miles at {rateLabel(rate.rate_tenth_cents)} = <strong>{formatMoney(mileageAmount(total, rate.rate_tenth_cents))}</strong></>
          : `${rate.year} rate: ${rateLabel(rate.rate_tenth_cents)} a mile.`}
      </p>
      <Field label="How should the business record it?" hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
        <Select value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value })}
          options={[['due_to_owner', 'Owed back to me (reimbursement)'], ['contribution', 'Owner contribution (money put into the business)']]} />
      </Field>
      {problem && <p className="text-sm text-problem">{problem}</p>}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save local trip'}</Button>
      </DialogFooter>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Trip log (each business's Cash Flow tab)
// ---------------------------------------------------------------------------
export function TripLog({ entityId }: { entityId: string }) {
  const trips = useTrips(entityId)
  const voidTrip = useVoidTrip()
  const removeCost = useRemoveTripCost()
  const list = (trips.data ?? []).filter((t) => t.status === 'posted')
  if (list.length === 0) return null
  return (
    <TripLogView list={list} error={voidTrip.error ?? removeCost.error} voiding={voidTrip.isPending} removing={removeCost.isPending}
      onVoid={(t) => voidTrip.mutate({ trip: t.id, reason: 'trip removed in the trip log' })}
      onRemove={(id) => removeCost.mutate(id)}
      openReceipt={async (doc) => { const v = await latestPath(doc); if (v) await openFile(v.storage_path, v.file_name) }}
      editor={(t, close) => <TripBuilder trip={t} onDone={close} onCancel={close} />} />
  )
}

/** The list of trips with their costs; shared by businesses and the rental property. */
export function TripLogView({ list, error, voiding, removing, onVoid, onRemove, openReceipt, editor, title = 'Trips and mileage' }: {
  list: Trip[]; error: unknown; voiding: boolean; removing: boolean; onVoid: (t: Trip) => void; onRemove: (id: string) => void
  openReceipt: (ref: string) => Promise<void>; editor: (t: Trip, close: () => void) => ReactNode; title?: string
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [editingId, setEditing] = useState<string | null>(null)
  const [receiptError, setReceiptError] = useState<unknown>(null)
  const editing = list.find((t) => t.id === editingId)
  const removeCost = { isPending: removing }
  const voidTrip = { isPending: voiding }
  const viewReceipt = async (doc: string) => {
    setReceiptError(null)
    try { await openReceipt(doc) } catch (e) { setReceiptError(e) }
  }
  const remove = (detail: string) => { if (confirm('Remove this cost from the trip? Its expense is voided; nothing is deleted.')) onRemove(detail) }

  return (
    <Card title={title}>
      <ErrorNote error={error ?? receiptError} />
      <div className="divide-y divide-line">
        {list.map((t) => (
          <Fragment key={t.id}>
            <button type="button" className="flex w-full items-center gap-4 py-3 text-left hover:bg-stone-50" onClick={() => setOpen(open === t.id ? null : t.id)}>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{tripTitle(t)}</span>
                <span className="block truncate text-sm text-muted">
                  {[tripDates(t), modeLabel[t.travel_mode], t.locations.map(placeLabel).filter(Boolean).join(' · ')].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="text-sm text-muted">{summary(t)}</span>
              <span className="tabular w-28 text-right font-medium">{formatMoney(BigInt(t.amount_minor))}</span>
              <span className="text-muted">{open === t.id ? '▾' : '▸'}</span>
            </button>
            {open === t.id && (
              <div className="mb-3 rounded-xl bg-stone-50 px-4 py-3 text-sm">
                {t.name && <p><span className="text-muted">Purpose:</span> {t.purpose}</p>}
                {t.met_with && <p><span className="text-muted">Met with:</span> {t.met_with}</p>}
                {t.discussed && <p className="whitespace-pre-wrap"><span className="text-muted">Discussed:</span> {t.discussed}</p>}
                <table className="mt-3 w-full">
                  <tbody className="divide-y divide-line">
                    {t.days.map((d) => (
                      <tr key={d.expense_detail_id}>
                        <td className="w-28 py-1.5 align-top text-muted">{formatDate(d.date)}</td>
                        <td className="py-1.5">
                          <span className="font-medium">Drive</span> <span className="text-muted tabular">{miles(d.miles_tenths)} mi at {rateLabel(d.rate_tenth_cents)}</span>
                          <ul className="ml-3 text-muted">{d.legs.map((l, i) => <li key={i}>{l.from} → {l.to} <span className="tabular">{miles(l.miles_tenths)} mi</span></li>)}</ul>
                        </td>
                        <td className="py-1.5 align-top text-muted">Personal vehicle</td>
                        <td className="py-1.5 text-right align-top tabular">{formatMoney(BigInt(d.amount_minor))}</td>
                        <td className="py-1.5 pl-3 text-right align-top">
                          <button type="button" className="text-muted hover:text-problem" disabled={removeCost.isPending} onClick={() => remove(d.expense_detail_id)}>Remove</button>
                        </td>
                      </tr>
                    ))}
                    {t.items.map((c) => (
                      <tr key={c.expense_detail_id}>
                        <td className="w-28 py-1.5 align-top text-muted">{formatDate(c.date)}</td>
                        <td className="py-1.5">{c.kind !== 'ground' && c.kind !== 'other' && <span className="font-medium">{kindLabel[c.kind]} </span>}{costLine(c)}
                          {c.receipt_document_id && <button type="button" className="ml-2 text-accent" onClick={() => void viewReceipt(c.receipt_document_id!)}>Receipt</button>}
                        </td>
                        <td className="py-1.5 align-top text-muted">{c.paid_from ?? ''}</td>
                        <td className="py-1.5 text-right align-top tabular">{formatMoney(BigInt(c.amount_minor))}</td>
                        <td className="py-1.5 pl-3 text-right align-top">
                          <button type="button" className="text-muted hover:text-problem" disabled={removeCost.isPending} onClick={() => remove(c.expense_detail_id)}>Remove</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {t.days.length + t.items.length === 0 && <p className="mt-2 text-muted">No costs on this trip yet.</p>}
                <div className="mt-3 flex justify-end gap-2">
                  <Button type="button" variant="quiet" disabled={voidTrip.isPending}
                    onClick={() => { if (confirm('Remove this whole trip? All of its expenses are voided; nothing is deleted.')) onVoid(t) }}>
                    Remove trip
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => setEditing(t.id)}>Add to this trip</Button>
                </div>
              </div>
            )}
          </Fragment>
        ))}
      </div>
      {editing && (
        <Dialog open wide title={`Add to ${tripTitle(editing)}`} onClose={() => setEditing(null)}>
          {editor(editing, () => setEditing(null))}
        </Dialog>
      )}
    </Card>
  )
}

function summary(t: Trip) {
  const n = (k: TripCostKind) => t.items.filter((c) => c.kind === k).length
  const parts: string[] = []
  if (n('flight')) parts.push(`${n('flight')} flight${n('flight') === 1 ? '' : 's'}`)
  if (t.days.length) parts.push(`${miles(t.miles_tenths)} mi`)
  if (n('lodging')) parts.push(`${n('lodging')} stay${n('lodging') === 1 ? '' : 's'}`)
  if (n('meal')) parts.push(`${n('meal')} meal${n('meal') === 1 ? '' : 's'}`)
  const rest = n('ground') + n('other')
  if (rest) parts.push(`${rest} other`)
  return parts.join(' · ')
}

