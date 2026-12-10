/** Formats an ISO date (YYYY-MM-DD) for display without time-zone shifts. */
export const formatDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—'

/** Today's local date as YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString('en-CA')
