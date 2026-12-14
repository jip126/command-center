// Rental property: its own left-nav tab, kept apart from the businesses (Patrick 2026-12-13).
import { type FormEvent, useMemo, useState } from 'react'
import { Link, Navigate, NavLink, useNavigate, useParams } from 'react-router-dom'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney, sum, toDecimal, type Cents } from '../../lib/money'
import { Badge, Button, Card, Dialog, DialogFooter, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { exportTable } from '../reports/download'
import { addressOf, detailTable, scheduleETable } from './report'
import { monthLabel, monthOf, recentMonths, rentalFlags, ym } from './flags'
import { categories, categoryLabel, categoryOf, depreciationFor, isMoneyIn, receiptOptional, totals } from './categories'
import { EntryDialog, MortgageDialog } from './EntryDialog'
import { RentalTrips } from './RentalTrips'
import { openReceipt, useRentalBills, useRentalEntries, useRentalProperties, useSaveBill, useSaveProperty,
  type RentalBill, type RentalEntry, type RentalProperty } from './api'

const tabs = [
  ['', 'Overview'], ['money', 'Income and expenses'], ['bills', 'Bills'], ['trips', 'Trips'], ['details', 'Property details'], ['taxes', 'Tax summary'],
] as const

const m = (v: number | string | null | undefined) => (v == null ? '—' : formatMoney(BigInt(v)))

export function RentalsHome() {
  const props = useRentalProperties()
  const [adding, setAdding] = useState(false)
  if (props.isLoading) return <p className="text-muted">Loading…</p>
  const list = props.data ?? []
  if (list.length === 1 && !adding) return <Navigate to={`/rentals/${list[0].id}`} replace />
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Rental property" subtitle="Owned personally and kept apart from the businesses."
        actions={<Button onClick={() => setAdding(true)}>Add property</Button>} />
      <Card>
        <Table head={['Property', 'Address', 'Rent', 'Status']} empty={list.length ? undefined : 'No rental properties yet.'}>
          {list.map((p) => (
            <tr key={p.id}>
              <Td><Link className="font-medium text-accent hover:underline" to={`/rentals/${p.id}`}>{p.name}</Link></Td>
              <Td>{addressOf(p)}</Td><Td className="tabular">{m(p.monthly_rent_minor)}</Td><Td><StatusBadge p={p} /></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {adding && <NewPropertyDialog onClose={() => setAdding(false)} />}
    </div>
  )
}

const StatusBadge = ({ p }: { p: RentalProperty }) =>
  <Badge tone={p.status === 'rented' ? 'good' : p.status === 'vacant' ? 'attention' : 'neutral'}>{p.status === 'rented' ? 'Rented' : p.status === 'vacant' ? 'Vacant' : 'Sold'}</Badge>

function NewPropertyDialog({ onClose }: { onClose: () => void }) {
  const save = useSaveProperty()
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [line1, setLine1] = useState('')
  const [city, setCity] = useState('')
  const [region, setRegion] = useState('SC')
  async function submit(e: FormEvent) {
    e.preventDefault()
    const p = await save.mutateAsync({ name: name.trim() || line1.trim(), address_line1: line1.trim() || null, city: city.trim() || null, region })
    onClose()
    nav(`/rentals/${p.id}/details`)
  }
  return (
    <Dialog open title="Add a rental property" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Street address"><Input required value={line1} onChange={(e) => setLine1(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City"><Input value={city} onChange={(e) => setCity(e.target.value)} /></Field>
          <Field label="State"><Input value={region} maxLength={2} onChange={(e) => setRegion(e.target.value.toUpperCase())} /></Field>
        </div>
        <Field label="Short name" hint="How it shows in the app. Defaults to the street address."><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <ErrorNote error={save.error} />
        <DialogFooter><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>Add</Button></DialogFooter>
      </form>
    </Dialog>
  )
}

export function RentalPage() {
  const { propertyId = '', tab = '' } = useParams()
  const props = useRentalProperties()
  const p = props.data?.find((x) => x.id === propertyId)
  if (props.isLoading) return <p className="text-muted">Loading…</p>
  if (!p) return <Navigate to="/rentals" replace />
  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-1 flex items-center gap-3 pr-24">
        <h1 className="text-2xl font-semibold">{p.name}</h1><StatusBadge p={p} />
      </div>
      <p className="mb-4 text-muted">{addressOf(p)} · Owned personally, reported on Schedule E</p>
      <nav aria-label="Rental sections" className="-mx-1 mb-8 flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map(([path, label]) => (
          <NavLink key={path} to={`/rentals/${p.id}${path ? `/${path}` : ''}`} end
            className={({ isActive }) => `whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${
              isActive ? 'border-accent font-medium text-accent' : 'border-transparent text-muted hover:text-ink'}`}>{label}</NavLink>
        ))}
      </nav>
      {tab === '' && <Overview p={p} />}
      {tab === 'money' && <Money p={p} />}
      {tab === 'bills' && <Bills p={p} />}
      {tab === 'trips' && <RentalTrips p={p} />}
      {tab === 'details' && <Details p={p} />}
      {tab === 'taxes' && <Taxes p={p} />}
    </div>
  )
}

function Stat({ label, value, tone, note }: { label: string; value: string; tone?: 'good' | 'attention'; note?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <p className="text-sm text-muted">{label}</p>
      <p className={`tabular mt-1 text-2xl font-semibold ${tone === 'attention' ? 'text-attention' : tone === 'good' ? 'text-good' : ''}`}>{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  )
}

function Overview({ p }: { p: RentalProperty }) {
  const entries = useRentalEntries(p.id)
  const bills = useRentalBills(p.id)
  const year = new Date().getFullYear()
  const rows = (entries.data ?? []).filter((e) => e.entry_date.startsWith(String(year)))
  const t = totals(rows)
  const dep = depreciationFor(year, p)
  const flags = rentalFlags(p, bills.data ?? [], entries.data ?? [])
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={`Rental income ${year}`} value={formatMoney(t.income)} />
        <Stat label={`Expenses ${year}`} value={formatMoney(t.expenses)} note="Deductible expenses only" />
        <Stat label="Net before depreciation" value={formatMoney(t.net)} tone={t.net < 0n ? 'attention' : 'good'}
          note={dep != null ? `Depreciation estimate ${formatMoney(dep)}` : 'Depreciation needs purchase details'} />
      </div>
      <Card title="Needs attention">
        {flags.length === 0 ? <p className="text-sm text-good">Everything is up to date.</p> : (
          <ul className="space-y-2 text-sm">
            {flags.map((f) => (
              <li key={f.text} className="flex items-start justify-between gap-4 rounded-lg bg-attention-soft px-3 py-2">
                <span>{f.text}</span>
                <Link to={`/rentals/${p.id}/${f.tab}`} className="shrink-0 font-medium text-accent hover:underline">Open</Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Lease">
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <dt className="text-muted">Rent</dt><dd className="tabular">{m(p.monthly_rent_minor)} a month{p.rent_due_day ? `, due day ${p.rent_due_day}` : ''}</dd>
            <dt className="text-muted">Lease</dt><dd>{formatDate(p.lease_start)} to {formatDate(p.lease_end)}</dd>
            <dt className="text-muted">Security deposit</dt><dd className="tabular">{m(p.security_deposit_minor)}</dd>
            <dt className="text-muted">Managed by</dt><dd>{p.managed_by || 'Self-managed'}</dd>
          </dl>
        </Card>
        <Card title="Mortgage">
          {p.debt_status === 'none' ? <p className="text-sm text-good">No outstanding debt.</p> : (
            <dl className="grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-muted">Lender</dt><dd>{p.mortgage_lender ?? '—'}{p.mortgage_account_mask ? ` ···${p.mortgage_account_mask}` : ''}</dd>
              <dt className="text-muted">Balance</dt><dd className="tabular">{m(p.mortgage_balance_minor)}{p.mortgage_balance_as_of ? ` as of ${formatDate(p.mortgage_balance_as_of)}` : ''}</dd>
              <dt className="text-muted">Rate</dt><dd>{p.mortgage_rate_bps != null ? `${(p.mortgage_rate_bps / 100).toFixed(2)}%` : '—'}</dd>
              <dt className="text-muted">Payment</dt><dd className="tabular">{m(p.mortgage_payment_minor)}{p.mortgage_due_day ? `, due day ${p.mortgage_due_day}` : ''}</dd>
            </dl>
          )}
        </Card>
      </div>
    </div>
  )
}

function Money({ p }: { p: RentalProperty }) {
  const entries = useRentalEntries(p.id)
  const bills = useRentalBills(p.id)
  const [year, setYear] = useState(String(new Date().getFullYear()))
  const [open, setOpen] = useState<null | { entry?: RentalEntry; category?: string }>(null)
  const [mortgage, setMortgage] = useState<null | { group?: RentalEntry[] }>(null)
  const nav = useNavigate()
  const all = entries.data ?? []
  const years = [...new Set([String(new Date().getFullYear()), ...all.map((e) => e.entry_date.slice(0, 4))])].sort().reverse()
  const rows = all.filter((e) => e.entry_date.startsWith(year))
  // A mortgage payment is several entries; show it as one row.
  const shown = useMemo(() => {
    const seen = new Set<string>()
    const out: { key: string; items: RentalEntry[] }[] = []
    for (const e of rows) {
      if (e.group_id) {
        if (seen.has(e.group_id)) continue
        seen.add(e.group_id)
        out.push({ key: e.group_id, items: rows.filter((x) => x.group_id === e.group_id) })
      } else out.push({ key: e.id, items: [e] })
    }
    return out
  }, [rows])
  const t = totals(rows)
  return (
    <div>
      <PageHeader title="Income and expenses" subtitle="Everything paid or received for this property."
        actions={<>
          <Button variant="secondary" onClick={() => setOpen({ category: 'rent' })}>Log rent</Button>
          <Button variant="secondary" onClick={() => setMortgage({})}>Log mortgage payment</Button>
          <Button onClick={() => setOpen({ category: 'repairs' })}>Log expense</Button>
        </>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Income" value={formatMoney(t.income)} />
        <Stat label="Expenses" value={formatMoney(t.expenses)} />
        <Stat label="Net" value={formatMoney(t.net)} tone={t.net < 0n ? 'attention' : 'good'} />
        <Stat label="Paid, not deductible" value={formatMoney(t.notDeductible)} note="Principal, escrow, improvements" />
      </div>
      <Card actions={<div className="flex gap-1 rounded-xl bg-stone-100 p-1 text-sm">
        {years.map((y) => <button key={y} onClick={() => setYear(y)} className={`rounded-lg px-3 py-1.5 ${y === year ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}>{y}</button>)}
      </div>} title={`Entries in ${year}`}>
        <Table head={['Date', 'What', 'Paid to / from', 'Note', 'Amount', 'Receipt']}
          empty={entries.isLoading ? 'Loading…' : shown.length ? undefined : 'Nothing logged for this year yet.'}>
          {shown.map(({ key, items }) => {
            const e = items[0]
            const group = items.length > 1 || !!e.group_id
            const total = sum(items.map((x) => BigInt(x.amount_minor)))
            const into = !group && isMoneyIn(e.category)
            return (
              <tr key={key} className="cursor-pointer hover:bg-stone-50"
                onClick={() => (e.trip_id ? nav(`/rentals/${p.id}/trips`) : group ? setMortgage({ group: items }) : setOpen({ entry: e }))}>
                <Td className="whitespace-nowrap">{formatDate(e.entry_date)}</Td>
                <Td>{group ? <>Mortgage payment<span className="block text-xs text-muted">
                  {items.map((x) => `${categoryLabel(x.category).replace('Mortgage ', '')} ${formatMoney(BigInt(x.amount_minor))}`).join(' · ')}</span></>
                  : <>{categoryLabel(e.category)}{categoryOf(e.category)?.kind !== 'income' && categoryOf(e.category)?.kind !== 'expense' &&
                    <span className="ml-2"><Badge>Not an expense</Badge></span>}</>}</Td>
                <Td>{e.payee ?? ''}</Td>
                <Td className="text-muted">{group ? '' : e.memo ?? ''}{e.period_month && !group ? <span className="block text-xs">For {monthLabel(e.period_month.slice(0, 7))}</span> : null}</Td>
                <Td className={`tabular whitespace-nowrap text-right ${into ? 'text-good' : ''}`}>{into ? '+' : ''}{formatMoney(total)}</Td>
                <Td>{e.receipt_path ? <button className="text-accent hover:underline" onClick={(ev) => { ev.stopPropagation(); void openReceipt(e.receipt_path!, e.receipt_name ?? 'receipt') }}>View</button>
                  : receiptOptional(e.category) ? '' : <Badge tone="attention">Missing</Badge>}</Td>
              </tr>
            )
          })}
        </Table>
      </Card>
      <p className="mt-4 text-xs text-muted">Click an entry to change or remove it (trip costs open the Trips tab). Mortgage interest is the only part of a mortgage payment that is an expense;
        at year end, check it against Form 1098 from the lender and log the property tax and insurance the lender paid from escrow.</p>
      {open && <EntryDialog property={p} bills={bills.data ?? []} entry={open.entry} preset={{ category: open.category }} onClose={() => setOpen(null)} />}
      {mortgage && <MortgageDialog property={p} group={mortgage.group} onClose={() => setMortgage(null)} />}
    </div>
  )
}

const freq = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Once a year'], ['as_needed', 'As needed']] as const
const billCategories = categories.filter((c) => c.kind === 'expense').map((c) => [c.code, c.label] as const)

function Bills({ p }: { p: RentalProperty }) {
  const bills = useRentalBills(p.id)
  const entries = useRentalEntries(p.id)
  const [edit, setEdit] = useState<Partial<RentalBill> | null>(null)
  const [pay, setPay] = useState<{ bill: RentalBill; period: string } | null>(null)
  const [entry, setEntry] = useState<RentalEntry | null>(null)
  // January of this year through this month, so the whole tax year is in view (Patrick 2026-12-14).
  const months = recentMonths(new Date().getMonth() + 1).reverse()
  const list = (bills.data ?? []).filter((b) => b.active)
  const ended = (bills.data ?? []).filter((b) => !b.active)
  const paid = (b: RentalBill, k: string) => (entries.data ?? []).filter((e) => e.bill_id === b.id && monthOf(e) === k)
  const cur = ym(new Date())
  return (
    <div>
      <PageHeader title="Bills" subtitle="Utilities, cleaning, lawn care and anything else you pay for the house regularly."
        actions={<Button onClick={() => setEdit({ property_id: p.id, frequency: 'monthly', category: 'utilities', active: true })}>Add bill</Button>} />
      <Card>
        <Table head={['Bill', 'Usual', ...months.map(monthLabel)]} empty={list.length ? undefined : 'No bills yet.'}>
          {list.map((b) => (
            <tr key={b.id}>
              <Td><button className="text-left font-medium hover:text-accent" onClick={() => setEdit(b)}>{b.name}</button>
                <span className="block text-xs text-muted">{[b.vendor, categoryLabel(b.category), freq.find(([k]) => k === b.frequency)?.[1]].filter(Boolean).join(' · ')}</span></Td>
              <Td className="tabular whitespace-nowrap">{m(b.usual_amount_minor)}</Td>
              {months.map((k) => {
                const got = paid(b, k)
                if (got.length) return (
                  <Td key={k}><button className="tabular whitespace-nowrap text-good hover:underline" onClick={() => setEntry(got[0])}>
                    {formatMoney(sum(got.map((g) => BigInt(g.amount_minor))))}</button>
                    {got.some((g) => !g.receipt_path) && <span className="block text-xs text-attention">No bill attached</span>}</Td>
                )
                const expected = b.frequency === 'monthly' && k < cur
                return <Td key={k}><button className={`whitespace-nowrap text-sm hover:underline ${expected ? 'text-attention' : 'text-muted'}`}
                  onClick={() => setPay({ bill: b, period: `${k}-01` })}>{expected ? 'Missing' : 'Log'}</button></Td>
              })}
            </tr>
          ))}
        </Table>
      </Card>
      {ended.length > 0 && <p className="mt-3 text-sm text-muted">Stopped: {ended.map((b) => <button key={b.id} className="mr-2 hover:underline" onClick={() => setEdit(b)}>{b.name}</button>)}</p>}
      {edit && <BillDialog bill={edit} onClose={() => setEdit(null)} />}
      {pay && <EntryDialog property={p} bills={bills.data ?? []} preset={{ bill: pay.bill, period: pay.period }} onClose={() => setPay(null)} />}
      {entry && <EntryDialog property={p} bills={bills.data ?? []} entry={entry} onClose={() => setEntry(null)} />}
    </div>
  )
}

function BillDialog({ bill, onClose }: { bill: Partial<RentalBill>; onClose: () => void }) {
  const save = useSaveBill()
  const [f, setF] = useState({ name: bill.name ?? '', vendor: bill.vendor ?? '', category: bill.category ?? 'utilities',
    frequency: bill.frequency ?? 'monthly', usual: bill.usual_amount_minor != null ? toDecimal(BigInt(bill.usual_amount_minor)) : '' })
  const usual = (() => { try { return f.usual.trim() ? parseMoney(f.usual) : null } catch { return undefined } })()
  async function submit(e: FormEvent, active = bill.active ?? true) {
    e.preventDefault()
    await save.mutateAsync({ id: bill.id, property_id: bill.property_id, name: f.name.trim(), vendor: f.vendor.trim() || null,
      category: f.category, frequency: f.frequency as RentalBill['frequency'], usual_amount_minor: usual != null ? Number(usual) : null, active })
    onClose()
  }
  return (
    <Dialog open title={bill.id ? 'Change bill' : 'Add a bill'} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Electricity" /></Field>
          <Field label="Company"><Input value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
          <Field label="Type of expense"><Select options={billCategories} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></Field>
          <Field label="How often"><Select options={freq} value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value as RentalBill['frequency'] })} /></Field>
          <Field label="Usual amount"><Input inputMode="decimal" value={f.usual} onChange={(e) => setF({ ...f, usual: e.target.value })} placeholder="Optional" /></Field>
        </div>
        <ErrorNote error={save.error} />
        <DialogFooter>
          {bill.id && <Button variant="quiet" className="mr-auto" onClick={(e) => void submit(e as unknown as FormEvent, !bill.active)}>
            {bill.active ? 'Stop tracking' : 'Track again'}</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!f.name.trim() || usual === undefined || save.isPending}>Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

type Draft = Record<string, string | boolean>
const moneyKeys = ['purchase_price_minor', 'closing_costs_minor', 'land_value_minor', 'monthly_rent_minor', 'security_deposit_minor',
  'hoa_dues_minor', 'mortgage_balance_minor', 'mortgage_payment_minor'] as const
const textKeys = ['name', 'address_line1', 'address_line2', 'city', 'region', 'postal_code', 'purchase_date', 'placed_in_service_date',
  'lease_start', 'lease_end', 'managed_by', 'hoa_name', 'mortgage_lender', 'mortgage_account_mask', 'mortgage_balance_as_of', 'notes',
  'status', 'property_type', 'debt_status'] as const
const intKeys = ['rent_due_day', 'mortgage_due_day'] as const

function Details({ p }: { p: RentalProperty }) {
  const save = useSaveProperty()
  const init = (): Draft => {
    const d: Draft = { mortgage_escrow: p.mortgage_escrow, rate: p.mortgage_rate_bps != null ? (p.mortgage_rate_bps / 100).toFixed(2) : '' }
    for (const k of textKeys) d[k] = (p[k] as string | null) ?? ''
    for (const k of moneyKeys) d[k] = p[k] != null ? toDecimal(BigInt(p[k]!)) : ''
    for (const k of intKeys) d[k] = p[k] != null ? String(p[k]) : ''
    return d
  }
  const [d, setD] = useState<Draft>(init)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const s = (k: string) => (d[k] as string) ?? ''
  const bind = (k: string) => ({ value: s(k), onChange: (e: { target: { value: string } }) => { setSaved(false); setD({ ...d, [k]: e.target.value }) } })

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    try {
      const patch: Record<string, unknown> = { id: p.id, mortgage_escrow: d.mortgage_escrow as boolean }
      for (const k of textKeys) patch[k] = s(k).trim() || null
      patch.name = s('name').trim() || p.name
      patch.region = s('region').trim().toUpperCase() || 'SC'
      for (const k of moneyKeys) {
        const v = s(k).trim()
        let c: Cents | null = null
        if (v) { try { c = parseMoney(v) } catch { throw new Error(`Check the amount "${v}".`) } }
        patch[k] = c != null ? Number(c) : null
      }
      for (const k of intKeys) patch[k] = s(k).trim() ? Number(s(k)) : null
      patch.mortgage_rate_bps = s('rate').trim() ? Math.round(Number(s('rate')) * 100) : null
      if (Number.isNaN(patch.mortgage_rate_bps)) throw new Error('Check the interest rate.')
      await save.mutateAsync(patch as Partial<RentalProperty>)
      setSaved(true)
    } catch (err) { setError(err) }
  }

  const dep = depreciationFor(new Date().getFullYear(), p)
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-6">
      <Card title="Property">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Short name"><Input {...bind('name')} /></Field>
          <Field label="Status"><Select options={[['rented', 'Rented'], ['vacant', 'Vacant'], ['sold', 'Sold']]} {...bind('status')} /></Field>
          <Field label="Type"><Select options={[['single_family', 'Single-family home'], ['townhouse', 'Townhouse'], ['condo', 'Condo'], ['multi_family', 'Multi-family'], ['other', 'Other']]} {...bind('property_type')} /></Field>
          <Field label="Street address"><Input {...bind('address_line1')} /></Field>
          <Field label="City"><Input {...bind('city')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="State"><Input maxLength={2} {...bind('region')} /></Field>
            <Field label="ZIP"><Input {...bind('postal_code')} /></Field>
          </div>
        </div>
      </Card>
      <Card title="Purchase and depreciation">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Purchase date"><Input type="date" {...bind('purchase_date')} /></Field>
          <Field label="First rented out" hint="Placed in service. Leave blank if it was a rental from the purchase date.">
            <Input type="date" {...bind('placed_in_service_date')} /></Field>
          <div />
          <Field label="Purchase price"><Input inputMode="decimal" {...bind('purchase_price_minor')} /></Field>
          <Field label="Closing costs added to cost"><Input inputMode="decimal" {...bind('closing_costs_minor')} /></Field>
          <Field label="Land value" hint="From the county assessment; land isn't depreciated."><Input inputMode="decimal" {...bind('land_value_minor')} /></Field>
        </div>
        <p className="mt-3 text-sm text-muted">{dep != null ? `Depreciation estimate for ${new Date().getFullYear()}: ${formatMoney(dep)} (27.5 years, straight line). Your CPA confirms the real figure.`
          : 'Depreciation is estimated once the purchase price and land value are filled in.'}
          {' '}If you lived in the house before renting it, the CPA uses its value when it became a rental instead.</p>
      </Card>
      <Card title="Lease">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Monthly rent"><Input inputMode="decimal" {...bind('monthly_rent_minor')} /></Field>
          <Field label="Rent due day"><Input type="number" min={1} max={31} {...bind('rent_due_day')} /></Field>
          <Field label="Security deposit held"><Input inputMode="decimal" {...bind('security_deposit_minor')} /></Field>
          <Field label="Lease starts"><Input type="date" {...bind('lease_start')} /></Field>
          <Field label="Lease ends"><Input type="date" {...bind('lease_end')} /></Field>
          <Field label="Property manager" hint="Leave blank if self-managed."><Input {...bind('managed_by')} /></Field>
          <Field label="HOA"><Input {...bind('hoa_name')} placeholder="None" /></Field>
          <Field label="HOA dues (each payment)"><Input inputMode="decimal" {...bind('hoa_dues_minor')} /></Field>
        </div>
      </Card>
      <Card title="Mortgage">
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={s('debt_status') === 'none'}
            onChange={(e) => { setSaved(false); setD({ ...d, debt_status: e.target.checked ? 'none' : 'has_debt' }) }} />
          No outstanding debt on this property
        </label>
        {s('debt_status') !== 'none' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Lender"><Input {...bind('mortgage_lender')} /></Field>
            <Field label="Loan number, last 4"><Input maxLength={6} {...bind('mortgage_account_mask')} /></Field>
            <Field label="Interest rate (%)"><Input inputMode="decimal" {...bind('rate')} placeholder="6.25" /></Field>
            <Field label="Balance"><Input inputMode="decimal" {...bind('mortgage_balance_minor')} /></Field>
            <Field label="Balance as of"><Input type="date" {...bind('mortgage_balance_as_of')} /></Field>
            <div />
            <Field label="Monthly payment"><Input inputMode="decimal" {...bind('mortgage_payment_minor')} /></Field>
            <Field label="Due day"><Input type="number" min={1} max={31} {...bind('mortgage_due_day')} /></Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" checked={!!d.mortgage_escrow} onChange={(e) => { setSaved(false); setD({ ...d, mortgage_escrow: e.target.checked }) }} />
              Taxes and insurance paid through escrow
            </label>
          </div>
        )}
      </Card>
      <Card title="Notes"><TextArea {...bind('notes')} /></Card>
      <ErrorNote error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="text-sm text-good">Saved</span>}
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save details'}</Button>
      </div>
    </form>
  )
}

function Taxes({ p }: { p: RentalProperty }) {
  const entries = useRentalEntries(p.id)
  const [year, setYear] = useState(new Date().getFullYear() - (new Date().getMonth() < 3 ? 1 : 0))
  const rows = (entries.data ?? []).filter((e) => e.entry_date.startsWith(String(year)))
  const t = scheduleETable(p, year, rows)
  const detail = detailTable(p, year, rows)
  return (
    <div>
      <PageHeader title="Tax summary" subtitle="Schedule E totals for the year. The full package for your CPA is in the CPA Export Center."
        actions={<>
          <Select options={Array.from({ length: 4 }, (_, k) => { const y = String(new Date().getFullYear() - k); return [y, y] as const })}
            value={String(year)} onChange={(e) => setYear(Number(e.target.value))} />
          <Button variant="secondary" onClick={() => void exportTable(t, 'pdf', `schedule_e_${p.name}_${year}`)}>PDF</Button>
          <Button variant="secondary" onClick={() => void exportTable(detail, 'xlsx', `rental_detail_${p.name}_${year}`)}>Detail (Excel)</Button>
        </>} />
      <Card>
        <Table head={['Line', 'Item', 'Amount']}>
          {t.rows.map((r, i) => (
            <tr key={i} className={r.style === 'total' ? 'font-semibold' : r.style === 'heading' ? 'text-muted' : ''}>
              <Td className="w-16">{r.cells[0] as string}</Td><Td>{r.cells[1] as string}</Td>
              <Td className="tabular text-right">{r.cells[2] != null ? formatMoney(r.cells[2] as Cents) : ''}</Td>
            </tr>
          ))}
        </Table>
        <p className="mt-4 text-xs text-muted">{t.note}</p>
      </Card>
      <p className="mt-4 text-sm text-muted">As of {formatDate(today())}. <Link className="text-accent hover:underline" to="/cpa-export">Open the CPA Export Center</Link></p>
    </div>
  )
}
