import { Link } from 'react-router-dom'
import { useAuth } from '../../auth/AuthProvider'
import { Badge, Button, Card, PageHeader } from '../../ui/kit'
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
