import { Link } from 'react-router-dom'
import { useEntities } from '../modules/entities/api'
import { formatMoney, sum } from '../lib/money'
import { today } from '../lib/dates'
import { isDebt, useExpenses, useFinancialAccounts } from '../modules/spending/api'
import { formationLabel, stageLabel } from '../modules/entities/types'
import { Badge } from '../ui/kit'
import { EstablishmentOverview } from '../modules/tasks/Establishment'
import { CodbAlert } from '../modules/spending/SharedBills'
import { ProfitabilityOverview } from '../modules/spending/Profitability'

export function Dashboard() {
  const entities = useEntities()
  const list = entities.data ?? []
  const accounts = useFinancialAccounts()
  const expenses = useExpenses()
  const business = (accounts.data ?? []).filter((a) => a.is_active && a.ownership === 'business')
  const bal = (a: { current_balance_minor: number | null }) => BigInt(a.current_balance_minor ?? 0)
  const cash = sum(business.filter((a) => !isDebt(a.account_type)).map(bal))
  const debt = sum(business.filter((a) => isDebt(a.account_type)).map(bal))
  const month = today().slice(0, 7)
  const spent = sum((expenses.data ?? []).filter((x) => x.entry_date.startsWith(month)).map((x) => BigInt(x.amount_minor)))
  const cards: { title: string; value: string; note: string; to?: string; tone?: string }[] = [
    { title: 'Businesses', value: String(list.length), note: list.length ? 'In your portfolio' : 'Add your first business to begin' },
    { title: 'Business cash', value: formatMoney(cash), note: 'Bank balances across all businesses', to: '/accounts' },
    { title: 'Business debt', value: formatMoney(debt), note: debt > 0n ? 'Owed across all businesses' : 'No debt recorded', to: '/accounts', tone: debt > 0n ? 'text-attention' : '' },
    { title: 'Spent this month', value: formatMoney(spent), note: 'Across all businesses', to: '/reports' },
  ]

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold">Portfolio</h1>
      <p className="mt-1 text-muted">A combined management view. Not consolidated financial statements.</p>
      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((c) => (
          <Link key={c.title} to={c.to ?? '/businesses'} className="rounded-2xl border border-line bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition hover:border-accent/40">
            <h2 className="text-sm font-medium text-muted">{c.title}</h2>
            <p className={`tabular mt-2 text-2xl font-semibold ${c.tone ?? ''}`}>{c.value}</p>
            <p className="mt-1 text-sm text-muted">{c.note}</p>
          </Link>
        ))}
      </div>
      <CodbAlert />
      <ProfitabilityOverview entities={list} />
      <EstablishmentOverview entities={list} />
      {list.length > 0 && (
        <>
          <h2 className="mt-10 mb-4 text-lg font-semibold">Businesses</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {list.map((e) => (
              <Link key={e.id} to={`/b/${e.id}`}
                className="rounded-2xl border border-line bg-card p-5 transition hover:border-accent/40 hover:shadow-sm">
                <p className="font-semibold">{e.legal_name}</p>
                <div className="mt-2 flex items-center gap-2 text-sm text-muted">
                  <Badge tone="accent">{stageLabel(e.stage)}</Badge>
                  <span>{formationLabel(e.formation_status)}</span>
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
