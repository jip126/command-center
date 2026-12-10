import { Fragment, useState, type FormEvent } from 'react'
import { formatDate, today } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { Button, Card, DialogFooter, ErrorNote, Field, Input, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { mileageAmount, parseMiles, rateLabel, useMileageRates, useRecordTrip, useTrips, useVoidTrip, type Trip } from './api'

type LegDraft = { from: string; to: string; miles: string }
type DayDraft = { date: string; legs: LegDraft[] }
const miles = (t: number) => (t / 10).toFixed(1)
const blankLeg = (from = ''): LegDraft => ({ from, to: '', miles: '' })
const nextDate = (d: string) => {
  const x = new Date(`${d}T12:00:00`)
  x.setDate(x.getDate() + 1)
  return x.toLocaleDateString('en-CA')
}
const tripDates = (t: Pick<Trip, 'start_date' | 'end_date'>) =>
  t.start_date === t.end_date ? formatDate(t.start_date) : `${formatDate(t.start_date)} to ${formatDate(t.end_date)}`

/**
 * Log a business trip in a personal vehicle: the trip as a whole (its dates, purpose,
 * who you met), then the days you drove and the legs driven on each day. Each travel
 * day is expensed at its year's mileage rate. Shown inside Quick Expense.
 */
export function TripForm({ defaultEntity, onDone, onCancel }: { defaultEntity?: string; onDone: () => void; onCancel: () => void }) {
  const entities = useEntities()
  const rates = useMileageRates()
  const record = useRecordTrip()
  const start0 = today()
  const [f, setF] = useState({ entity: defaultEntity ?? '', start: start0, end: start0, purpose: '', metWith: '', discussed: '', treatment: 'due_to_owner' })
  const [days, setDays] = useState<DayDraft[]>([{ date: start0, legs: [blankLeg()] }])
  const [problem, setProblem] = useState('')

  const rateFor = (date: string) => rates.data?.find((r) => r.year === Number(date.slice(0, 4)))
  const dayTotals = days.map((d) => {
    const parsed = d.legs.map((l) => parseMiles(l.miles))
    const m = parsed.every((x) => x !== null) ? parsed.reduce<number>((t, x) => t + (x ?? 0), 0) : null
    const rate = d.date ? rateFor(d.date) : undefined
    return { parsed, miles: m, rate, amount: m !== null && rate ? mileageAmount(m, rate.rate_tenth_cents) : null }
  })
  const allKnown = dayTotals.every((d) => d.amount !== null)
  const totalMiles = dayTotals.reduce((t, d) => t + (d.miles ?? 0), 0)
  const totalAmount = dayTotals.reduce((t, d) => t + (d.amount ?? 0n), 0n)
  const missingYears = [...new Set(days.filter((d) => d.date && !rateFor(d.date)).map((d) => d.date.slice(0, 4)))]

  const setDay = (i: number, patch: Partial<DayDraft>) => setDays(days.map((d, j) => (j === i ? { ...d, ...patch } : d)))
  const setLeg = (i: number, k: number, patch: Partial<LegDraft>) =>
    setDay(i, { legs: days[i].legs.map((l, j) => (j === k ? { ...l, ...patch } : l)) })
  const addLeg = (i: number, back = false) => {
    const legs = days[i].legs
    const last = legs[legs.length - 1]
    setDay(i, { legs: [...legs, back ? { from: last.to, to: legs[0].from, miles: '' } : blankLeg(last.to)] })
  }
  // The first and last travel days follow the trip's dates; days added in between
  // go before the last one.
  const multi = days.length > 1
  const addDay = () => {
    const before = multi ? days[days.length - 2] : days[0]
    let date = before.date ? nextDate(before.date) : f.start
    if (multi && date >= days[days.length - 1].date) date = ''
    if (date > f.end) date = ''
    const prevLegs = before.legs
    const day = { date, legs: [blankLeg(prevLegs[prevLegs.length - 1]?.to ?? '')] }
    setDays(multi ? [...days.slice(0, -1), day, days[days.length - 1]] : [...days, day])
  }
  const syncDates = (start: string, end: string) => {
    let next = days.map((d, i) => (i === 0 ? { ...d, date: start } : d))
    if (end > start) {
      if (next.length === 1) next = [...next, { date: end, legs: [{ ...blankLeg(), to: next[0].legs[0].from }] }]
      else next = next.map((d, i) => (i === next.length - 1 ? { ...d, date: end } : d))
    } else if (next.length === 2 && next[1].legs.every((l) => !l.miles.trim())) {
      next = next.slice(0, 1)
    }
    setDays(next)
  }
  const setStart = (start: string) => {
    if (!start) return setF({ ...f, start })
    const end = f.end < start ? start : f.end
    setF({ ...f, start, end })
    syncDates(start, end)
  }
  const setEnd = (end: string) => {
    setF({ ...f, end })
    if (end && f.start && end >= f.start) syncDates(f.start, end)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    if (f.end < f.start) return setProblem('The trip has to end on or after the day it starts.')
    if (days.some((d) => !d.date || d.date < f.start || d.date > f.end)) return setProblem('Each travel day has to fall within the trip dates.')
    if (new Set(days.map((d) => d.date)).size !== days.length) return setProblem('Each travel day can only be listed once. Add more legs to that day instead.')
    if (days.some((d, i) => d.legs.some((l, k) => !l.from.trim() || !l.to.trim() || dayTotals[i].parsed[k] === null)))
      return setProblem('Each leg needs a start, an end and its miles (like 12.4).')
    if (missingYears.length) return setProblem(`No mileage rate is set for ${missingYears.join(' and ')}. Add it under Settings.`)
    await record.mutateAsync({
      entity: f.entity, start: f.start, end: f.end, purpose: f.purpose.trim(), metWith: f.metWith.trim(), discussed: f.discussed.trim(),
      ownerTreatment: f.treatment,
      days: [...days].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
        const i = days.indexOf(d)
        return { date: d.date, legs: d.legs.map((l, k) => ({ from: l.from.trim(), to: l.to.trim(), miles_tenths: dayTotals[i].parsed[k]! })) }
      }),
    })
    onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Whose trip is this?">
        <Select required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}
          options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Trip starts"><Input type="date" required value={f.start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Trip ends"><Input type="date" required min={f.start} value={f.end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      <Field label="Purpose of the trip"><Input required value={f.purpose} placeholder="Art review with the contractor" onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      <Field label="Who you met with"><Input value={f.metWith} placeholder="Names and companies" onChange={(e) => setF({ ...f, metWith: e.target.value })} /></Field>
      <Field label="What was discussed"><TextArea value={f.discussed} onChange={(e) => setF({ ...f, discussed: e.target.value })} /></Field>

      <div>
        <p className="text-sm font-medium">Travel days</p>
        <p className="mb-2 text-xs text-muted">The days within the trip that you drove, and the legs you drove on each.</p>
        <div className="space-y-3">
          {days.map((d, i) => (
            <div key={i} className="rounded-lg border border-line p-3">
              <div className="mb-2 flex items-center gap-3">
                <Input type="date" aria-label={`Travel day ${i + 1} date`} className="max-w-44" min={f.start} max={f.end} value={d.date}
                  readOnly={i === 0 || i === days.length - 1} title={i === 0 || i === days.length - 1 ? 'Set by the trip dates' : undefined}
                  onChange={(e) => setDay(i, { date: e.target.value })} />
                {multi && (i === 0 || i === days.length - 1) && <span className="text-xs font-medium text-muted">{i === 0 ? 'First day' : 'Last day'}</span>}
                <span className="text-sm text-muted tabular">
                  {dayTotals[i].miles !== null && `${miles(dayTotals[i].miles!)} mi`}
                  {dayTotals[i].amount !== null && ` · ${formatMoney(dayTotals[i].amount!)}`}
                </span>
                {days.length > 1 && i !== 0 && i !== days.length - 1 && (
                  <button type="button" className="ml-auto text-sm text-muted hover:text-problem" onClick={() => setDays(days.filter((_, j) => j !== i))}>
                    Remove day
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {d.legs.map((l, k) => (
                  <div key={k} className="grid grid-cols-[1fr_1fr_6rem_1.5rem] items-center gap-2">
                    <Input aria-label={`Day ${i + 1} leg ${k + 1} from`} placeholder="From" value={l.from} onChange={(e) => setLeg(i, k, { from: e.target.value })} />
                    <Input aria-label={`Day ${i + 1} leg ${k + 1} to`} placeholder="To" value={l.to} onChange={(e) => setLeg(i, k, { to: e.target.value })} />
                    <Input aria-label={`Day ${i + 1} leg ${k + 1} miles`} placeholder="Miles" inputMode="decimal" value={l.miles} onChange={(e) => setLeg(i, k, { miles: e.target.value })} />
                    {d.legs.length > 1
                      ? <button type="button" aria-label={`Remove day ${i + 1} leg ${k + 1}`} className="text-muted hover:text-problem"
                          onClick={() => setDay(i, { legs: d.legs.filter((_, j) => j !== k) })}>✕</button>
                      : <span />}
                  </div>
                ))}
              </div>
              <div className="mt-2 flex gap-4 text-sm">
                <button type="button" className="text-accent" onClick={() => addLeg(i)}>+ Add a leg</button>
                {d.legs[0].from.trim() && (
                  <button type="button" className="text-accent" onClick={() => addLeg(i, true)}>+ Add the drive back to {d.legs[0].from.trim()}</button>
                )}
              </div>
            </div>
          ))}
        </div>
        {f.end > f.start && <button type="button" className="mt-2 text-sm text-accent" onClick={addDay}>+ Add a travel day in between</button>}
      </div>

      <div className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
        {missingYears.length
          ? `No mileage rate is set for ${missingYears.join(' and ')}. Add it under Settings.`
          : allKnown
            ? <>Trip total: {miles(totalMiles)} miles over {days.length} travel day{days.length === 1 ? '' : 's'} = <strong>{formatMoney(totalAmount)}</strong></>
            : `Rate: ${[...new Set(dayTotals.map((d) => d.rate).filter(Boolean).map((r) => `${r!.year} ${rateLabel(r!.rate_tenth_cents)} a mile`))].join(', ')}.`}
      </div>
      <Field label="How should the business record it?" hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
        <Select value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value })}
          options={[['due_to_owner', 'Owed back to me (reimbursement)'], ['contribution', 'Owner contribution (money put into the business)']]} />
      </Field>
      {problem && <p className="text-sm text-problem">{problem}</p>}
      <ErrorNote error={record.error} />
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={record.isPending}>{record.isPending ? 'Saving…' : 'Save trip'}</Button>
      </DialogFooter>
    </form>
  )
}

/** A business's mileage log (shown on its Cash Flow tab when it has trips). */
export function MileageLog({ entityId }: { entityId: string }) {
  const trips = useTrips(entityId)
  const voidTrip = useVoidTrip()
  const [open, setOpen] = useState<string | null>(null)
  const list = (trips.data ?? []).filter((t) => t.status === 'posted')
  if (list.length === 0) return null
  return (
    <Card title="Mileage log">
      <ErrorNote error={voidTrip.error} />
      <Table head={['Dates', 'Purpose', 'Met with', 'Travel days', 'Miles', 'Expensed']}>
        {list.map((t) => (
          <Fragment key={t.id}>
            <tr className="cursor-pointer hover:bg-stone-50" onClick={() => setOpen(open === t.id ? null : t.id)}>
              <Td className="whitespace-nowrap">{tripDates(t)}</Td>
              <Td className="font-medium">{t.purpose}</Td>
              <Td>{t.met_with ?? ''}</Td>
              <Td className="tabular">{t.days.length}</Td>
              <Td className="tabular">{miles(t.miles_tenths)}</Td>
              <Td className="tabular">{formatMoney(BigInt(t.amount_minor))}</Td>
            </tr>
            {open === t.id && (
              <tr className="bg-stone-50">
                <td colSpan={6} className="px-3 py-3 text-sm">
                  <div className="space-y-2">
                    {t.days.map((d) => (
                      <div key={d.date}>
                        <p className="font-medium">
                          {formatDate(d.date)}{' '}
                          <span className="font-normal text-muted tabular">
                            {miles(d.miles_tenths)} mi at {rateLabel(d.rate_tenth_cents)} = {formatMoney(BigInt(d.amount_minor))}
                          </span>
                        </p>
                        <ul className="ml-4 space-y-0.5">
                          {d.legs.map((l, i) => <li key={i}>{l.from} → {l.to} <span className="tabular text-muted">{miles(l.miles_tenths)} mi</span></li>)}
                        </ul>
                      </div>
                    ))}
                  </div>
                  {t.discussed && <p className="mt-2 whitespace-pre-wrap text-muted">Discussed: {t.discussed}</p>}
                  <div className="mt-3 flex justify-end">
                    <Button type="button" variant="quiet" disabled={voidTrip.isPending}
                      onClick={() => { if (confirm('Remove this trip? Its mileage expenses are voided with reversing entries, and nothing is deleted.')) voidTrip.mutate({ trip: t.id, reason: 'trip removed in the mileage log' }) }}>
                      Remove trip
                    </Button>
                  </div>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </Table>
    </Card>
  )
}
