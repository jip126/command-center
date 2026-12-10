import { Link } from 'react-router-dom'
import { useAuth } from '../../auth/AuthProvider'
import { useState } from 'react'
import { Badge, Button, Card, ErrorNote, Input, PageHeader, Table, Td } from '../../ui/kit'
import { rateLabel, useMileageRates, useSaveMileageRate } from '../spending/api'
import { useBackupRuns, useBackupSettings } from './api'

export function Account() {
  const { session, signOut } = useAuth()
  const key = useBackupSettings()
  const runs = useBackupRuns()
  const lastOk = runs.data?.find((r) => r.status === 'ok')
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Settings" />
      <div className="space-y-6">
        <Card title="Your account">
          <div className="flex items-center justify-between gap-4 text-sm">
            <div>
              <p>{session?.user.email}</p>
              <p className="mt-1 text-muted">Two-step sign-in is on.</p>
            </div>
            <Button variant="secondary" onClick={() => void signOut()}>Sign out</Button>
          </div>
        </Card>
        <MileageRates />
        <Card title="Backups" actions={<Link className="text-sm text-accent" to="/backups">Open backups</Link>}>
          <div className="flex items-center gap-3 text-sm">
            {!key.data ? <Badge tone="attention">No backup key</Badge> : lastOk ? <Badge tone="good">Working</Badge> : <Badge tone="attention">No backup saved yet</Badge>}
            <span className="text-muted">{lastOk ? `Last saved ${new Date(lastOk.finished_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : 'Backups run every Monday and Thursday.'}</span>
          </div>
        </Card>
      </div>
    </div>
  )
}

function MileageRates() {
  const rates = useMileageRates()
  const save = useSaveMileageRate()
  const [year, setYear] = useState(() => String(new Date().getFullYear() + 1))
  const [cents, setCents] = useState('')
  const parsed = (() => { const m = cents.trim().match(/^(\d{1,3})(?:\.(\d))?$/); return m ? Number(m[1]) * 10 + Number(m[2] ?? 0) : null })()
  return (
    <Card title="Mileage rates">
      <p className="-mt-2 mb-3 text-sm text-muted">Personal vehicle trips are expensed at the rate for the year of the trip. The IRS publishes the
        business standard mileage rate each December; add the new year's rate when it comes out.</p>
      <Table head={['Year', 'Rate per mile', 'Source']}>
        {(rates.data ?? []).map((r) => (
          <tr key={r.year}><Td>{r.year}</Td><Td className="tabular">{rateLabel(r.rate_tenth_cents)}</Td><Td className="text-muted">{r.source}</Td></tr>
        ))}
      </Table>
      <form className="mt-4 flex flex-wrap items-end gap-3 text-sm" onSubmit={(e) => {
        e.preventDefault()
        if (parsed && /^\d{4}$/.test(year)) save.mutate({ year: Number(year), rate_tenth_cents: parsed }, { onSuccess: () => setCents('') })
      }}>
        <label className="space-y-1"><span className="block text-muted">Year</span><Input className="w-24" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} /></label>
        <label className="space-y-1"><span className="block text-muted">Cents per mile</span><Input className="w-32" inputMode="decimal" placeholder="72.5" value={cents} onChange={(e) => setCents(e.target.value)} /></label>
        <Button type="submit" variant="secondary" disabled={!parsed || save.isPending}>Save rate</Button>
      </form>
      <ErrorNote error={save.error} />
    </Card>
  )
}
