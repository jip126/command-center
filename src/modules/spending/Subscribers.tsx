import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatDate } from '../../lib/dates'
import { formatMoney, parseMoney } from '../../lib/money'
import { db, unwrap } from '../../lib/supabase'
import { Button, Card, Dialog, ErrorNote, Field, Input, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { useProducts } from './api'
import { readCsv } from './csv'

type Metric = {
  id: string; entity_id: string; product_id: string | null; source: string; period_start: string; period_end: string
  dimension: string; dimension_value: string; active_subscribers: number | null; new_subscribers: number | null
  cancelled_subscribers: number | null; trial_subscribers: number | null; revenue_minor: number | null
  offering_id: string | null; purchases: number | null; buyers: number | null
}
type Offering = {
  id: string; entity_id: string; product_id: string; kind: 'subscription' | 'add_on'; name: string; price_minor: number | null
  currency: string; billing: string; store_sku: string | null; is_active: boolean; sort_order: number
}

const sources = [['app_store', 'App Store'], ['google_play', 'Google Play'], ['stripe', 'Stripe'], ['steam', 'Steam'],
  ['web_analytics', 'Web analytics'], ['manual', 'Entered by hand'], ['other', 'Other']] as const
const dimensions = [['total', 'Overall totals'], ['country', 'Country'], ['region', 'State or region'], ['city', 'City'],
  ['platform', 'Platform'], ['device', 'Device type'], ['os_version', 'OS version'], ['app_version', 'App version'],
  ['plan', 'Plan or tier'], ['age_band', 'Age range'], ['gender', 'Gender'], ['language', 'Language'],
  ['acquisition_channel', 'Where they came from']] as const
const dimLabel = (d: string) => dimensions.find(([k]) => k === d)?.[1] ?? d
const subMetrics = [['active', 'Active'], ['new', 'New'], ['cancelled', 'Cancelled'], ['trial', 'On trial'], ['revenue', 'Revenue']] as const
const addOnMetrics = [['purchases', 'Purchases'], ['buyers', 'Buyers'], ['revenue', 'Revenue']] as const
const metricsFor = (kind: Offering['kind']) => (kind === 'subscription' ? subMetrics : addOnMetrics)
type MetricKey = 'active' | 'new' | 'cancelled' | 'trial' | 'purchases' | 'buyers' | 'revenue'
const billings = [['monthly', 'Monthly'], ['annual', 'Yearly'], ['quarterly', 'Quarterly'], ['weekly', 'Weekly'],
  ['one_time', 'One-time'], ['consumable', 'Consumable'], ['other', 'Other']] as const

const useOfferings = (entityId: string | undefined) =>
  useQuery({
    queryKey: ['product_offerings', entityId],
    enabled: !!entityId,
    queryFn: () => unwrap<Offering[]>(db().from('product_offerings').select('*').eq('entity_id', entityId!).order('sort_order').order('name')),
  })

const useMetrics = (entityId: string | undefined) =>
  useQuery({
    queryKey: ['subscriber_metrics', entityId],
    enabled: !!entityId,
    queryFn: () => unwrap<Metric[]>(db().from('subscriber_metrics').select('*').eq('entity_id', entityId!)
      .order('period_end', { ascending: false }).limit(10000)),
  })

const n = (v: number | null) => BigInt(v ?? 0)
function totals(rows: Metric[]) {
  return rows.reduce((t, r) => ({
    active: t.active + n(r.active_subscribers), new: t.new + n(r.new_subscribers), cancelled: t.cancelled + n(r.cancelled_subscribers),
    trial: t.trial + n(r.trial_subscribers), revenue: t.revenue + n(r.revenue_minor),
    purchases: t.purchases + n(r.purchases), buyers: t.buyers + n(r.buyers),
  }), { active: 0n, new: 0n, cancelled: 0n, trial: 0n, revenue: 0n, purchases: 0n, buyers: 0n })
}
type Totals = ReturnType<typeof totals>
const show = (t: Totals, k: MetricKey) => (k === 'revenue' ? formatMoney(t.revenue) : t[k].toLocaleString())

/** An offering's figures for a period: its overall row if imported, otherwise the sum of its first breakdown. */
function offeringTotals(rows: Metric[]) {
  const total = rows.filter((r) => r.dimension === 'total')
  if (total.length) return totals(total)
  const first = dimensions.map(([k]) => k).find((d) => rows.some((r) => r.dimension === d))
  return totals(rows.filter((r) => r.dimension === first))
}
const share = (part: bigint, whole: bigint) => (whole === 0n ? '—' : `${(part * 1000n / whole) / 10n}.${(part * 1000n / whole) % 10n}%`)

export function Subscribers() {
  const { businessId } = useParams()
  const entities = useEntities()
  const products = useProducts()
  const [picked, setPicked] = useState('')
  const entityId = businessId ?? (picked || entities.data?.[0]?.id)
  const data = useMetrics(entityId)
  const offerings = useOfferings(entityId)
  const productOptions = (products.data ?? []).filter((p) => p.entity_id === entityId)
  const [productPick, setProductPick] = useState('')
  const product = productOptions.find((p) => p.id === productPick)?.id ?? productOptions[0]?.id
  const [source, setSource] = useState('')
  const [periodKey, setPeriodKey] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [editing, setEditing] = useState<Partial<Offering> | null>(null)

  const offers = (offerings.data ?? []).filter((o) => o.product_id === product && o.is_active)
  const all = (data.data ?? []).filter((r) => r.offering_id && offers.some((o) => o.id === r.offering_id) && (!source || r.source === source))
  const periods = [...new Set(all.map((r) => `${r.period_start}|${r.period_end}`))].sort().reverse()
  const period = periodKey && periods.includes(periodKey) ? periodKey : periods[0]
  const rows = all.filter((r) => `${r.period_start}|${r.period_end}` === period)
  const of = (id: string) => rows.filter((r) => r.offering_id === id)
  const current = offers.find((o) => o.id === selected)

  if (entities.data && entities.data.length === 0) return <Card><p className="text-sm text-muted">Add a business first.</p></Card>

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {!businessId && <Select className="w-52" value={entityId ?? ''} onChange={(e) => { setPicked(e.target.value); setSelected(null) }}
            options={(entities.data ?? []).map((e) => [e.id, e.legal_name] as const)} />}
          {productOptions.length > 0 && <Select className="w-48" value={product ?? ''} onChange={(e) => { setProductPick(e.target.value); setSelected(null) }}
            options={productOptions.map((p) => [p.id, p.name] as const)} />}
          <Select className="w-40" value={source} onChange={(e) => setSource(e.target.value)} options={[['', 'All sources'], ...sources]} />
          {periods.length > 0 && <Select className="w-60" value={period} onChange={(e) => setPeriodKey(e.target.value)}
            options={periods.map((p) => { const [a, b] = p.split('|'); return [p, `${formatDate(a)} – ${formatDate(b)}`] as const })} />}
        </div>
        <Button disabled={offers.length === 0} onClick={() => setImporting(true)}>Import report</Button>
      </div>

      {productOptions.length === 0 ? (
        <Card>
          <p className="font-medium">No products yet</p>
          <p className="mt-1 text-sm text-muted">Subscribers are tracked per product. Add the app or game under this business's Products and projects first.</p>
          {entityId && <Link className="mt-3 inline-block text-sm text-accent" to={`/b/${entityId}/subscriptions#products`} reloadDocument>Add a product</Link>}
        </Card>
      ) : (
        <div className="space-y-6">
          {(['subscription', 'add_on'] as const).map((kind) => {
            const list = offers.filter((o) => o.kind === kind)
            const cols = metricsFor(kind)
            return (
              <Card key={kind} title={kind === 'subscription' ? 'Subscription types' : 'Add-ons and in-app purchases'}
                actions={<Button variant="quiet" onClick={() => setEditing({ entity_id: entityId, product_id: product, kind, billing: kind === 'subscription' ? 'monthly' : 'one_time' })}>
                  Add {kind === 'subscription' ? 'subscription type' : 'add-on'}</Button>}>
                <Table head={['Name', 'Price', ...cols.map(([, l]) => l), '']}
                  empty={list.length === 0 ? (kind === 'subscription' ? 'No subscription types yet, for example Monthly and Yearly.' : 'No add-ons yet, for example coin packs, skins or extra levels.') : undefined}>
                  {list.map((o) => {
                    const t = offeringTotals(of(o.id))
                    const hasData = of(o.id).length > 0
                    return (
                      <tr key={o.id} className={selected === o.id ? 'bg-accent-soft' : ''}>
                        <Td><button className="text-left font-medium hover:text-accent" onClick={() => setSelected(selected === o.id ? null : o.id)}>{o.name}</button>
                          {o.store_sku && <div className="text-xs text-muted">{o.store_sku}</div>}</Td>
                        <Td className="whitespace-nowrap text-muted">{o.price_minor == null ? '—' : formatMoney(BigInt(o.price_minor), o.currency)} · {billings.find(([k]) => k === o.billing)?.[1]}</Td>
                        {cols.map(([k]) => <Td key={k} className="tabular text-right">{hasData ? show(t, k) : '—'}</Td>)}
                        <Td className="whitespace-nowrap text-right">
                          <Button variant="quiet" onClick={() => setSelected(selected === o.id ? null : o.id)}>{selected === o.id ? 'Hide' : 'Demographics'}</Button>
                          <Button variant="quiet" onClick={() => setEditing(o)}>Edit</Button>
                        </Td>
                      </tr>
                    )
                  })}
                </Table>
              </Card>
            )
          })}
          {current && <Demographics offering={current} rows={of(current.id)} />}
        </div>
      )}
      <p className="mt-6 text-xs text-muted">
        Group totals only: no names, emails, device IDs or exact locations are stored. Store and analytics reports already hide very small groups.
      </p>
      {importing && <ImportMetrics offerings={offers} defaultOffering={selected ?? undefined} onClose={() => setImporting(false)} />}
      {editing && <OfferingForm initial={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function Demographics({ offering, rows }: { offering: Offering; rows: Metric[] }) {
  const dims = dimensions.map(([k]) => k).filter((d) => d !== 'total' && rows.some((r) => r.dimension === d))
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">{offering.name}: who {offering.kind === 'subscription' ? 'subscribes' : 'buys it'}</h2>
      {dims.length === 0 ? <Card><p className="text-sm text-muted">No breakdowns imported for this period yet. Import a report by country, platform, age range and so on.</p></Card> : (
        <div className="grid gap-6 lg:grid-cols-2">
          {dims.map((d) => <Breakdown key={d} kind={offering.kind} title={dimLabel(d)} rows={rows.filter((r) => r.dimension === d)} />)}
        </div>
      )}
    </section>
  )
}

function Breakdown({ title, rows, kind }: { title: string; rows: Metric[]; kind: Offering['kind'] }) {
  const merged = new Map<string, Metric[]>()
  for (const r of rows) merged.set(r.dimension_value, [...(merged.get(r.dimension_value) ?? []), r])
  const key: MetricKey = kind === 'subscription' ? 'active' : 'purchases'
  const list = [...merged.entries()].map(([value, rs]) => ({ value, t: totals(rs) }))
    .sort((a, b) => (a.t[key] === b.t[key] ? a.value.localeCompare(b.value) : a.t[key] > b.t[key] ? -1 : 1))
  const whole = list.reduce((s, x) => s + x.t[key], 0n)
  const cols = metricsFor(kind).filter(([k]) => k !== key && (k !== 'revenue' || list.some((x) => x.t.revenue !== 0n)))
  return (
    <Card title={`By ${title.toLowerCase()}`}>
      <Table head={[title, key === 'active' ? 'Active' : 'Purchases', 'Share', ...cols.map(([, l]) => l)]}>
        {list.map((x) => (
          <tr key={x.value}>
            <Td>
              {x.value || '—'}
              <div className="mt-1 h-1.5 rounded-full bg-stone-100">
                <div className="h-full rounded-full bg-accent" style={{ width: whole === 0n ? 0 : `${(x.t[key] * 100n) / whole}%` }} />
              </div>
            </Td>
            <Td className="tabular text-right">{x.t[key].toLocaleString()}</Td>
            <Td className="tabular text-right text-muted">{share(x.t[key], whole)}</Td>
            {cols.map(([k]) => <Td key={k} className="tabular text-right">{show(x.t, k)}</Td>)}
          </tr>
        ))}
      </Table>
    </Card>
  )
}

function OfferingForm({ initial, onClose }: { initial: Partial<Offering>; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ name: initial.name ?? '', price: initial.price_minor == null ? '' : formatMoney(BigInt(initial.price_minor)).replace('$', ''),
    billing: initial.billing ?? 'monthly', sku: initial.store_sku ?? '' })
  const [problem, setProblem] = useState('')
  const save = useMutation({
    mutationFn: (v: Partial<Offering>) => initial.id
      ? unwrap(db().from('product_offerings').update(v).eq('id', initial.id))
      : unwrap(db().from('product_offerings').insert({ ...v, entity_id: initial.entity_id, product_id: initial.product_id, kind: initial.kind })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['product_offerings'] }),
  })
  const sub = initial.kind === 'subscription'

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    let price: string | null = null
    try {
      if (f.price.trim()) { const c = parseMoney(f.price); if (c < 0n) throw new Error(); price = c.toString() }
    } catch { return setProblem('Enter a price like 4.99') }
    await save.mutateAsync({ name: f.name.trim(), price_minor: price as unknown as number, billing: f.billing, store_sku: f.sku.trim() || null })
    onClose()
  }

  return (
    <Dialog open title={initial.id ? `Edit ${initial.name}` : sub ? 'Add subscription type' : 'Add add-on or in-app purchase'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required autoFocus placeholder={sub ? 'e.g. Premium monthly' : 'e.g. 500 coins'} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Price"><Input inputMode="decimal" className="tabular" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label="Billing"><Select value={f.billing} onChange={(e) => setF({ ...f, billing: e.target.value })}
            options={sub ? billings.filter(([k]) => k !== 'one_time' && k !== 'consumable') : billings} /></Field>
        </div>
        <Field label="Store product ID" hint="Optional. Helps match store reports."><Input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        {problem && <p className="text-sm text-problem">{problem}</p>}
        <ErrorNote error={save.error} />
        <div className="flex items-center justify-between">
          {initial.id ? <Button type="button" variant="quiet" onClick={async () => {
            if (confirm('Retire this item? It is hidden, and its history is kept.')) { await save.mutateAsync({ is_active: false }); onClose() }
          }}>Retire</Button> : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>Save</Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

function guess(headers: string[], words: string[]) {
  return headers.find((h) => words.some((w) => h.toLowerCase().includes(w))) ?? ''
}

function ImportMetrics({ offerings, defaultOffering, onClose }: { offerings: Offering[]; defaultOffering?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ offering: defaultOffering ?? offerings[0]?.id ?? '', source: 'app_store', start: '', end: '', dimension: 'country' })
  const offering = offerings.find((o) => o.id === f.offering)
  const metrics = metricsFor(offering?.kind ?? 'subscription')
  const [csv, setCsv] = useState<{ name: string; headers: string[]; records: Record<string, string>[] } | null>(null)
  const [cols, setCols] = useState<Record<'value' | MetricKey, string>>({ value: '', active: '', new: '', cancelled: '', trial: '', purchases: '', buyers: '', revenue: '' })
  const [problem, setProblem] = useState('')

  const save = useMutation({
    mutationFn: (rows: unknown[]) => unwrap<number>(db().rpc('import_subscriber_metrics', {
      p_offering: f.offering, p_source: f.source, p_start: f.start, p_end: f.end,
      p_dimension: f.dimension, p_rows: rows, p_file_name: csv?.name ?? null,
    })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['subscriber_metrics'] }),
  })

  async function onFile(file: File | null) {
    if (!file) return setCsv(null)
    const parsed = readCsv(await file.text())
    setCsv({ name: file.name, ...parsed })
    const h = parsed.headers
    setCols({
      value: guess(h, [f.dimension.replace('_', ' '), 'country', 'region', 'territory', 'state', 'platform', 'device', 'plan', 'name']),
      active: guess(h, ['active', 'subscribers', 'subscriptions']), new: guess(h, ['new', 'started', 'activations']),
      cancelled: guess(h, ['cancel', 'churn']), trial: guess(h, ['trial']), revenue: guess(h, ['revenue', 'proceeds', 'sales', 'amount']),
      purchases: guess(h, ['purchases', 'units', 'quantity', 'count']), buyers: guess(h, ['buyers', 'customers', 'unique', 'purchasers']),
    })
  }

  const count = (text: string | undefined, line: number, label: string) => {
    if (text == null || text.trim() === '') return null
    const clean = text.replace(/[,\s]/g, '')
    if (!/^\d+$/.test(clean)) throw new Error(`Line ${line}: "${text}" is not a whole number for ${label}`)
    return Number(clean)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    if (!csv) return
    try {
      const rows = csv.records.map((r, i) => {
        const line = i + 2
        const value = f.dimension === 'total' ? '' : (r[cols.value] ?? '').trim()
        if (value.includes('@')) throw new Error(`Line ${line}: looks like an email address. Only group totals can be imported.`)
        return {
          value, active: count(r[cols.active], line, 'active'), new: count(r[cols.new], line, 'new'),
          cancelled: count(r[cols.cancelled], line, 'cancelled'), trial: count(r[cols.trial], line, 'trial'),
          purchases: count(r[cols.purchases], line, 'purchases'), buyers: count(r[cols.buyers], line, 'buyers'),
          revenue_minor: cols.revenue && r[cols.revenue]?.trim() ? parseMoney(r[cols.revenue]).toString() : null,
        }
      }).filter((r) => f.dimension === 'total' || r.value !== '')
      if (f.dimension === 'total' && rows.length !== 1) throw new Error('An overall totals file should have exactly one row.')
      const values = rows.map((r) => r.value)
      if (new Set(values).size !== values.length) throw new Error('Each group (for example each country) can appear only once in a file.')
      await save.mutateAsync(rows)
      onClose()
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Check the file')
    }
  }

  const colOptions = [['', '—'] as const, ...(csv?.headers ?? []).map((h) => [h, h] as const)]
  return (
    <Dialog open title="Import a subscriber report" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">One item and one breakdown per file, such as Premium monthly subscribers by country for November. Importing the same breakdown and period again replaces it.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source"><Select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} options={sources} /></Field>
          <Field label="Subscription type or add-on"><Select required value={f.offering} onChange={(e) => setF({ ...f, offering: e.target.value })}
            options={offerings.map((o) => [o.id, `${o.name} (${o.kind === 'subscription' ? 'subscription' : 'add-on'})`] as const)} /></Field>
          <Field label="Period start"><Input type="date" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="Period end"><Input type="date" required value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
        <Field label="Breakdown"><Select value={f.dimension} onChange={(e) => setF({ ...f, dimension: e.target.value })} options={dimensions} /></Field>
        <input type="file" accept=".csv,text/csv" required className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:py-2 file:text-accent"
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)} />
        {csv && (
          <div className="rounded-xl bg-page p-4">
            <p className="mb-3 text-sm">{csv.records.length} rows. Match the columns:</p>
            <div className="grid grid-cols-2 gap-3">
              {f.dimension !== 'total' && <Field label={dimLabel(f.dimension)}><Select value={cols.value} onChange={(e) => setCols({ ...cols, value: e.target.value })} options={colOptions} /></Field>}
              {metrics.map(([k, label]) => (
                <Field key={k} label={label}><Select value={cols[k]} onChange={(e) => setCols({ ...cols, [k]: e.target.value })} options={colOptions} /></Field>
              ))}
            </div>
          </div>
        )}
        {problem && <p className="text-sm text-problem">{problem}</p>}
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!csv || save.isPending || !f.start || !f.end || f.end < f.start || (f.dimension !== 'total' && !cols.value)}>
            {save.isPending ? 'Importing…' : 'Import'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
