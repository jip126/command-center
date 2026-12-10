import { Link } from 'react-router-dom'
import { useEntities } from '../modules/entities/api'
import { formationLabel, stageLabel } from '../modules/entities/types'
import { Badge } from '../ui/kit'
import { EstablishmentOverview } from '../modules/tasks/Establishment'

export function Dashboard() {
  const entities = useEntities()
  const list = entities.data ?? []
  const cards = [
    { title: 'Businesses', value: String(list.length), note: list.length ? 'In your portfolio' : 'Add your first business to begin' },
    { title: 'Spent this month', value: '$0.00', note: 'Across all businesses' },
    { title: 'Upcoming obligations', value: '—', note: 'Next 60 days' },
    { title: 'Needs review', value: '0', note: 'Transactions and receipts' },
  ]

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold">Portfolio</h1>
      <p className="mt-1 text-muted">A combined management view. Not consolidated financial statements.</p>
      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((c) => (
          <section key={c.title} className="rounded-2xl border border-line bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <h2 className="text-sm font-medium text-muted">{c.title}</h2>
            <p className="tabular mt-2 text-2xl font-semibold">{c.value}</p>
            <p className="mt-1 text-sm text-muted">{c.note}</p>
          </section>
        ))}
      </div>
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
