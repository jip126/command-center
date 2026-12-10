import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { formatMoney, sum } from '../../lib/money'
import { display, type ReportTable } from '../../lib/table'
import { Button, Card, ErrorNote, Input, PageHeader, Select, Table, Td } from '../../ui/kit'
import { useEntities, useEntity } from '../entities/api'
import { useProducts } from '../spending/api'
import { fetchActivity, useActivity, useExpenseRows, useLedger } from './api'
import { profitAndLoss } from './build'
import { buildReport, needsExpenses, needsLedger, reportList, type ReportKey } from './catalog'
import { exportTable } from './download'
import { presets, range, type Preset } from './period'

export function PeriodPicker({ value, onChange }: { value: { preset: Preset; from: string; to: string }; onChange: (v: { preset: Preset; from: string; to: string }) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select className="w-40" value={value.preset} options={presets}
        onChange={(e) => {
          const p = e.target.value as Preset
          onChange(p === 'custom' ? { ...value, preset: p } : { preset: p, ...range(p) })
        }} />
      {value.preset === 'custom' && <>
        <Input type="date" className="w-40" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
        <span className="text-muted">to</span>
        <Input type="date" className="w-40" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
      </>}
    </div>
  )
}

export function ReportView({ table }: { table: ReportTable }) {
  return (
    <div>
      <div className="mb-3">
        <h2 className="text-lg font-semibold">{table.title}</h2>
        {table.subtitle && <p className="text-sm text-muted">{table.subtitle}</p>}
      </div>
      <Table head={table.columns.map((c) => c.header)} empty={table.rows.length === 0 ? 'Nothing in this period.' : undefined}>
        {table.rows.map((r, i) => (
          <tr key={i} className={r.style === 'total' ? 'bg-stone-50' : ''}>
            {r.cells.map((c, j) => {
              const kind = table.columns[j]?.kind
              const strong = r.style === 'heading' || r.style === 'total' || r.style === 'subtotal'
              return <Td key={j} className={`${kind === 'money' ? 'tabular text-right whitespace-nowrap' : ''} ${strong ? 'font-semibold' : ''} ${kind === 'date' ? 'whitespace-nowrap' : ''}`}>
                {display(c, kind)}
              </Td>
            })}
          </tr>
        ))}
      </Table>
      {table.note && <p className={`mt-3 text-sm ${table.note.startsWith('Warning') ? 'text-problem' : 'text-muted'}`}>{table.note}</p>}
    </div>
  )
}

/** Old per-business Reports links land on the one Reports page. */
export function BusinessReportsRedirect() {
  const { businessId } = useParams()
  return <Navigate to={`/reports?b=${businessId}`} replace />
}

// One Reports page (gear menu): all businesses side by side, or one business in detail.
export function Reports() {
  const [params, setParams] = useSearchParams()
  const entities = useEntities()
  const picked = params.get('b') ?? ''
  return (
    <div>
      <div className="mx-auto mb-6 flex max-w-6xl items-center gap-3">
        <span className="text-sm text-muted">Showing</span>
        <Select className="w-72" value={picked} onChange={(e) => setParams(e.target.value ? { b: e.target.value } : {})}
          options={[['', 'All businesses'], ...(entities.data ?? []).map((e) => [e.id, e.legal_name] as const)]} />
      </div>
      {picked ? <BusinessReports key={picked} entityId={picked} /> : <PortfolioReports />}
    </div>
  )
}

function BusinessReports({ entityId }: { entityId: string }) {
  const entity = useEntity(entityId)
  const products = useProducts()
  const [period, setPeriod] = useState<{ preset: Preset; from: string; to: string }>({ preset: 'this_year', ...range('this_year') })
  const [report, setReport] = useState<ReportKey>('pnl')
  const [exportError, setExportError] = useState<unknown>(null)
  const activity = useActivity(entityId, period.from, period.to)
  const ledger = useLedger(entityId, period.from, period.to, needsLedger(report))
  const expenses = useExpenseRows(entityId, period.from, period.to, needsExpenses(report))
  const name = entity.data?.legal_name ?? ''
  const loading = activity.isLoading || (needsLedger(report) && ledger.isLoading) || (needsExpenses(report) && expenses.isLoading)
  const table = !loading && activity.data ? buildReport(report, {
    entity: name, period: { from: period.from, to: period.to }, activity: activity.data, ledger: ledger.data, expenses: expenses.data,
    productName: (id) => products.data?.find((p) => p.id === id)?.name ?? '',
  }) : null

  const doExport = (f: 'csv' | 'xlsx' | 'pdf') => {
    if (!table) return
    setExportError(null)
    exportTable(table, f, `${name} ${table.title} ${period.from} ${period.to}`).catch(setExportError)
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Reports" subtitle="Built from the posted ledger. Management splits are not included."
        actions={<Link to="/cpa-export"><Button variant="secondary">CPA export</Button></Link>} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select className="w-52" value={report} onChange={(e) => setReport(e.target.value as ReportKey)} options={reportList} />
          <PeriodPicker value={period} onChange={setPeriod} />
        </div>
        <div className="flex gap-2">
          {(['pdf', 'xlsx', 'csv'] as const).map((f) => (
            <Button key={f} variant="secondary" disabled={!table} onClick={() => doExport(f)}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</Button>
          ))}
        </div>
      </div>
      <Card>
        {loading ? <p className="text-sm text-muted">Loading…</p> : table ? <ReportView table={table} /> : null}
        <ErrorNote error={activity.error ?? ledger.error ?? expenses.error ?? exportError} />
      </Card>
    </div>
  )
}

function PortfolioReports() {
  const entities = useEntities()
  const [period, setPeriod] = useState<{ preset: Preset; from: string; to: string }>({ preset: 'this_year', ...range('this_year') })
  const list = entities.data ?? []
  const results = useQueries({
    queries: list.map((e) => ({ queryKey: ['activity', e.id, period.from, period.to], queryFn: () => fetchActivity(e.id, period.from, period.to) })),
  })
  const rows = list.map((e, i) => {
    const a = results[i]?.data
    if (!a) return { e, loading: true as const }
    const pnl = profitAndLoss(e.legal_name, period, a)
    const cash = sum(a.filter((x) => ['bank', 'cash', 'payment_processor'].includes(x.subtype)).map((x) => x.closing))
    const cards = -sum(a.filter((x) => x.subtype === 'credit_card').map((x) => x.closing))
    return { e, loading: false as const, income: pnl.totalIncome, expense: pnl.totalExpense, net: pnl.net, cash, cards }
  })
  const done = rows.filter((r) => !r.loading)
  const total = (k: 'income' | 'expense' | 'net' | 'cash' | 'cards') => sum(done.map((r) => (r.loading ? 0n : r[k])))

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Reports" subtitle="Each business keeps its own books. Totals here are a simple sum, not a consolidation."
        actions={<Link to="/cpa-export"><Button variant="secondary">CPA export</Button></Link>} />
      <div className="mb-4"><PeriodPicker value={period} onChange={setPeriod} /></div>
      <Card>
        <Table head={['Business', 'Income', 'Expenses', 'Net', 'Cash at end', 'Card balances']}
          empty={list.length === 0 ? 'No businesses yet.' : undefined}>
          {rows.map((r) => (
            <tr key={r.e.id}>
              <Td><Link className="font-medium hover:text-accent" to={`/reports?b=${r.e.id}`}>{r.e.legal_name}</Link></Td>
              {r.loading ? <Td className="text-muted">Loading…</Td> : <>
                <Td className="tabular text-right">{formatMoney(r.income)}</Td>
                <Td className="tabular text-right">{formatMoney(r.expense)}</Td>
                <Td className={`tabular text-right ${r.net < 0n ? 'text-muted' : ''}`}>{formatMoney(r.net)}</Td>
                <Td className="tabular text-right">{formatMoney(r.cash)}</Td>
                <Td className="tabular text-right">{formatMoney(r.cards)}</Td>
              </>}
            </tr>
          ))}
          {list.length > 1 && (
            <tr className="bg-stone-50 font-semibold">
              <Td>All businesses</Td>
              {(['income', 'expense', 'net', 'cash', 'cards'] as const).map((k) => <Td key={k} className="tabular text-right">{formatMoney(total(k))}</Td>)}
            </tr>
          )}
        </Table>
        <p className="mt-3 text-sm text-muted">A loss in early stages is normal while products are in development.</p>
      </Card>
    </div>
  )
}
