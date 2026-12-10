const cards = [
  { title: 'Businesses', value: '0', note: 'Add your first business to begin' },
  { title: 'Spent this month', value: '$0.00', note: 'Across all businesses' },
  { title: 'Upcoming obligations', value: '0', note: 'Next 60 days' },
  { title: 'Needs review', value: '0', note: 'Transactions and receipts' },
]

export function Dashboard() {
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
    </div>
  )
}
