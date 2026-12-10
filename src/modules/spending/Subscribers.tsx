import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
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
}

const sources = [['app_store', 'App Store'], ['google_play', 'Google Play'], ['stripe', 'Stripe'], ['steam', 'Steam'],
  ['web_analytics', 'Web analytics'], ['manual', 'Entered by hand'], ['other', 'Other']] as const
const dimensions = [['total', 'Overall totals'], ['country', 'Country'], ['region', 'State or region'], ['city', 'City'],
  ['platform', 'Platform'], ['device', 'Device type'], ['os_version', 'OS version'], ['app_version', 'App version'],
  ['plan', 'Plan or tier'], ['age_band', 'Age range'], ['gender', 'Gender'], ['language', 'Language'],
  ['acquisition_channel', 'Where they came from']] as const
const dimLabel = (d: string) => dimensions.find(([k]) => k === d)?.[1] ?? d
const metrics = [['active', 'Active'], ['new', 'New'], ['cancelled', 'Cancelled'], ['trial', 'On trial'], ['revenue', 'Revenue']] as const
type MetricKey = (typeof metrics)[number][0]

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
  }), { active: 0n, new: 0n, cancelled: 0n, trial: 0n, revenue: 0n })
}
const share = (part: bigint, whole: bigint) => (whole === 0n ? '—' : `${(part * 1000n / whole) / 10n}.${(part * 1000n / whole) % 10n}%`)

export function Subscribers() {
  const { businessId } = useParams()
  const entities = useEntities()
  const products = useProducts()
  const [picked, setPicked] = useState('')
  const entityId = businessId ?? (picked || entities.data?.[0]?.id)
  const data = useMetrics(entityId)
  const [product, setProduct] = useState('')
  const [source, setSource] = useState('')
  const [periodKey, setPeriodKey] = useState('')
  const [importing, setImporting] = useState(false)

  const all = (data.data ?? []).filter((r) => (!product || r.product_id === product) && (!source || r.source === source))
  const periods = [...new Set(all.map((r) => `${r.period_start}|${r.period_end}`))].sort().reverse()
  const period = periodKey && periods.includes(periodKey) ? periodKey : periods[0]
  const rows = all.filter((r) => `${r.period_start}|${r.period_end}` === period)
  const dims = dimensions.map(([k]) => k).filter((d) => d !== 'total' && rows.some((r) => r.dimension === d))
  // Overall figures come from "total" rows when present, otherwise from the first breakdown.
  const totalRows = rows.filter((r) => r.dimension === 'total')
  const t = totals(totalRows.length ? totalRows : rows.filter((r) => r.dimension === dims[0]))
  const productOptions = (products.data ?? []).filter((p) => p.entity_id === entityId)

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {!businessId && <Select className="w-52" value={entityId ?? ''} onChange={(e) => setPicked(e.target.value)}
            options={(entities.data ?? []).map((e) => [e.id, e.legal_name] as const)} />}
          <Select className="w-44" value={product} onChange={(e) => setProduct(e.target.value)}
            options={[['', 'All products'], ...productOptions.map((p) => [p.id, p.name] as const)]} />
          <Select className="w-40" value={source} onChange={(e) => setSource(e.target.value)} options={[['', 'All sources'], ...sources]} />
          {periods.length > 0 && <Select className="w-60" value={period} onChange={(e) => setPeriodKey(e.target.value)}
            options={periods.map((p) => { const [a, b] = p.split('|'); return [p, `${formatDate(a)} – ${formatDate(b)}`] as const })} />}
        </div>
        <Button disabled={!entityId} onClick={() => setImporting(true)}>Import report</Button>
      </div>

      {data.isLoading ? <p className="text-muted">Loading…</p> : rows.length === 0 ? (
        <Card>
          <p className="font-medium">No subscriber reports yet</p>
          <p className="mt-1 text-sm text-muted">
            Import a CSV summary from App Store Connect, Google Play, Stripe or your analytics tool, one breakdown at a time
            (for example subscribers by country). Only group totals are kept, never individual people.
          </p>
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-5">
            {metrics.map(([k, label]) => (
              <div key={k} className="rounded-2xl border border-line bg-card p-4">
                <p className="text-sm text-muted">{label}</p>
                <p className="tabular mt-1 text-xl font-semibold">{k === 'revenue' ? formatMoney(t.revenue) : t[k].toLocaleString()}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            {dims.map((d) => <Breakdown key={d} title={dimLabel(d)} rows={rows.filter((r) => r.dimension === d)} />)}
          </div>
        </div>
      )}
      <p className="mt-6 text-xs text-muted">
        Group totals only: no names, emails, device IDs or exact locations are stored. Store and analytics reports already hide very small groups.
      </p>
      {importing && entityId && <ImportMetrics entityId={entityId} onClose={() => setImporting(false)} />}
    </div>
  )
}

function Breakdown({ title, rows }: { title: string; rows: Metric[] }) {
  const merged = new Map<string, Metric[]>()
  for (const r of rows) merged.set(r.dimension_value, [...(merged.get(r.dimension_value) ?? []), r])
  const list = [...merged.entries()].map(([value, rs]) => ({ value, ...totals(rs) }))
    .sort((a, b) => (a.active === b.active ? a.value.localeCompare(b.value) : a.active > b.active ? -1 : 1))
  const whole = list.reduce((s, x) => s + x.active, 0n)
  const hasRevenue = list.some((x) => x.revenue !== 0n)
  return (
    <Card title={`By ${title.toLowerCase()}`}>
      <Table head={[title, 'Active', 'Share', 'New', 'Cancelled', ...(hasRevenue ? ['Revenue'] : [])]}>
        {list.map((x) => (
          <tr key={x.value}>
            <Td>
              {x.value || '—'}
              <div className="mt-1 h-1.5 rounded-full bg-stone-100">
                <div className="h-full rounded-full bg-accent" style={{ width: whole === 0n ? 0 : `${(x.active * 100n) / whole}%` }} />
              </div>
            </Td>
            <Td className="tabular text-right">{x.active.toLocaleString()}</Td>
            <Td className="tabular text-right text-muted">{share(x.active, whole)}</Td>
            <Td className="tabular text-right">{x.new.toLocaleString()}</Td>
            <Td className="tabular text-right">{x.cancelled.toLocaleString()}</Td>
            {hasRevenue && <Td className="tabular text-right">{formatMoney(x.revenue)}</Td>}
          </tr>
        ))}
      </Table>
    </Card>
  )
}

function guess(headers: string[], words: string[]) {
  return headers.find((h) => words.some((w) => h.toLowerCase().includes(w))) ?? ''
}

function ImportMetrics({ entityId, onClose }: { entityId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const products = useProducts()
  const [f, setF] = useState({ product: '', source: 'app_store', start: '', end: '', dimension: 'country' })
  const [csv, setCsv] = useState<{ name: string; headers: string[]; records: Record<string, string>[] } | null>(null)
  const [cols, setCols] = useState<Record<'value' | MetricKey, string>>({ value: '', active: '', new: '', cancelled: '', trial: '', revenue: '' })
  const [problem, setProblem] = useState('')

  const save = useMutation({
    mutationFn: (rows: unknown[]) => unwrap<number>(db().rpc('import_subscriber_metrics', {
      p_entity: entityId, p_product: f.product || null, p_source: f.source, p_start: f.start, p_end: f.end,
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
        <p className="text-sm text-muted">One breakdown per file, such as subscribers by country for one month. Importing the same breakdown and period again replaces it.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source"><Select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} options={sources} /></Field>
          <Field label="Product"><Select value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })}
            options={[['', 'All products'], ...(products.data ?? []).filter((p) => p.entity_id === entityId).map((p) => [p.id, p.name] as const)]} /></Field>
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
          <Button disabled={!csv || save.isPending || !f.start || !f.end || f.end < f.start || (f.dimension !== 'total' && !cols.value)}>
            {save.isPending ? 'Importing…' : 'Import'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
