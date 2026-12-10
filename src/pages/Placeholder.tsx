export function Placeholder({ title }: { title: string }) {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <div className="mt-8 rounded-2xl border border-dashed border-line bg-card p-10 text-center text-muted">
        This screen is built in a later Phase 1 milestone.
      </div>
    </div>
  )
}
