import { useState } from 'react'
import { Badge, Button, Card, Dialog, ErrorNote, Field, PageHeader, Table, Td } from '../../ui/kit'
import { useBackupRuns, useBackupSettings, useSaveRecipient, type BackupRun } from './api'
import type { BackupKey, Verified } from './verify'

// The age library loads only when a key is made or a backup is checked.
const lib = () => import('./verify')

const BACKUP_REPO = 'https://github.com/jip126/command-center-backups'
const WORKFLOW = 'https://github.com/jip126/command-center/actions/workflows/backup.yml'

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const mb = (n: number | null) => (n == null ? '' : n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`)

export function Backups() {
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Backups" subtitle="Encrypted copies of all your businesses' records and documents." />
      <div className="space-y-6">
        <BackupKeyCard />
        <BackupHistory />
        <VerifyCard />
      </div>
    </div>
  )
}

function BackupKeyCard() {
  const settings = useBackupSettings()
  const [open, setOpen] = useState(false)
  const s = settings.data
  return (
    <Card title="Backup key" actions={<Button variant={s ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>{s ? 'Replace key' : 'Create backup key'}</Button>}>
      {settings.isLoading ? <p className="text-sm text-muted">Loading…</p> : s ? (
        <div className="text-sm">
          <p>Backups are locked with your key, created {when(s.updated_at)}. Only the key file you saved can open them.</p>
          <p className="mt-2 break-all font-mono text-xs text-muted">{s.age_recipient}</p>
        </div>
      ) : (
        <p className="text-sm">
          Backups run twice a week, but they are only saved once you create a backup key. The key is made in this
          browser and downloaded to you. It never leaves your computer, so nobody else, including GitHub and Supabase, can read your backups.
        </p>
      )}
      <ErrorNote error={settings.error} />
      <CreateKeyDialog open={open} replacing={!!s} onClose={() => setOpen(false)} />
    </Card>
  )
}

function CreateKeyDialog({ open, replacing, onClose }: { open: boolean; replacing: boolean; onClose: () => void }) {
  const [key, setKey] = useState<BackupKey | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const save = useSaveRecipient()

  const close = () => { setKey(null); setSaved(false); setErr(null); save.reset(); onClose() }
  const create = async () => {
    setBusy(true); setErr(null)
    try {
      const k = await (await lib()).newBackupKey()
      setKey(k)
      await download(k)
    } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const download = async (k: BackupKey) => {
    const url = URL.createObjectURL(new Blob([(await lib()).keyFileText(k)], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `command-center-backup-key-${new Date().toLocaleDateString('en-CA')}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <Dialog open={open} title={replacing ? 'Replace backup key' : 'Create backup key'} onClose={close}>
      {!key ? (
        <div className="space-y-4 text-sm">
          {replacing && (
            <p className="rounded-lg bg-attention-soft px-3 py-2 text-attention">
              New backups will use the new key. Keep your old key file too: backups made before today still need it.
            </p>
          )}
          <p>This makes a key file and downloads it. Store it somewhere safe that is not this app, such as a password
            manager and a USB drive. If the key file is lost, the backups cannot be opened by anyone.</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button onClick={() => void create()} disabled={busy}>{busy ? 'Creating…' : 'Create and download key'}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 text-sm">
          <p>Your key file has downloaded. <button className="text-accent underline" onClick={() => void download(key)}>Download it again</button></p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            <span>I have stored the key file somewhere safe outside this app.</span>
          </label>
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button disabled={!saved || save.isPending} onClick={() => save.mutate(key.recipient, { onSuccess: close })}>
              {save.isPending ? 'Saving…' : 'Use this key'}
            </Button>
          </div>
        </div>
      )}
      <ErrorNote error={err} />
    </Dialog>
  )
}

function runBadge(r: BackupRun) {
  if (r.status === 'ok') return <Badge tone="good">Saved</Badge>
  if (r.file_name) return <Badge tone="attention">Saved, check failed</Badge>
  return <Badge tone="problem">Not saved</Badge>
}

function BackupHistory() {
  const runs = useBackupRuns()
  const list = runs.data ?? []
  const lastOk = list.find((r) => r.status === 'ok')
  const [now] = useState(() => Date.now())
  const overdue = !lastOk || now - new Date(lastOk.finished_at).getTime() > 8 * 86_400_000
  return (
    <Card title="Backup history" actions={<a className="text-sm text-accent hover:underline" href={WORKFLOW} target="_blank" rel="noreferrer">Run one now on GitHub</a>}>
      <p className={`mb-4 text-sm ${overdue ? 'text-problem' : 'text-muted'}`}>
        {lastOk ? `Last saved backup: ${when(lastOk.finished_at)}.` : 'No backup has been saved yet.'}
        {' '}Saved backups are in the <a className="text-accent hover:underline" href={BACKUP_REPO} target="_blank" rel="noreferrer">backups repository</a>.
      </p>
      <Table head={['When', 'Result', 'Restore test', 'Size', 'Documents', 'Note']} empty={runs.isLoading ? 'Loading…' : list.length ? undefined : 'No backup runs yet.'}>
        {list.map((r) => (
          <tr key={r.id}>
            <Td className="whitespace-nowrap">{when(r.finished_at)}</Td>
            <Td>{runBadge(r)}</Td>
            <Td>{r.restore_test === 'passed' ? <Badge tone="good">Passed</Badge> : r.restore_test === 'failed' ? <Badge tone="problem">Failed</Badge> : <span className="text-muted">Skipped</span>}</Td>
            <Td className="tabular">{mb(r.size_bytes)}</Td>
            <Td className="tabular">{r.storage_files ?? <span className="text-muted">not included</span>}</Td>
            <Td className="text-muted">
              {r.message}{' '}
              {r.run_url && <a className="text-accent hover:underline" href={r.run_url} target="_blank" rel="noreferrer">Details</a>}
            </Td>
          </tr>
        ))}
      </Table>
      <ErrorNote error={runs.error} />
    </Card>
  )
}

function VerifyCard() {
  const runs = useBackupRuns()
  const [file, setFile] = useState<File | null>(null)
  const [keyFile, setKeyFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Verified | null>(null)
  const [err, setErr] = useState<unknown>(null)
  const recorded = runs.data?.find((r) => r.file_name && file && r.file_name === file.name)

  const check = async () => {
    if (!file || !keyFile) return
    setBusy(true); setErr(null); setResult(null)
    try { setResult(await (await lib()).verifyBackup(file, await keyFile.text())) } catch (e) { setErr(e) } finally { setBusy(false) }
  }
  const mismatches = result?.rowCounts && recorded?.row_counts
    ? Object.keys(recorded.row_counts).filter((k) => recorded.row_counts![k] !== result.rowCounts![k]) : []

  return (
    <Card title="Check a backup">
      <p className="mb-4 text-sm text-muted">Pick a backup file (.age) from the backups repository and your key file. The check opens it
        in this browser only, lists what is inside and compares it with what the backup job recorded. Nothing is uploaded.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Backup file"><input type="file" accept=".age" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null) }} className="text-sm" /></Field>
        <Field label="Key file"><input type="file" accept=".txt,text/plain" onChange={(e) => { setKeyFile(e.target.files?.[0] ?? null); setResult(null) }} className="text-sm" /></Field>
      </div>
      <div className="mt-4 flex justify-end"><Button disabled={!file || !keyFile || busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check backup'}</Button></div>
      <ErrorNote error={err} />
      {result && (
        <div className="mt-4 space-y-3 text-sm">
          <p className="rounded-lg bg-good-soft px-3 py-2 text-good">
            The backup opens with this key. It holds {result.entries.length} files ({mb(result.totalBytes)} unpacked)
            {result.storageFiles != null ? `, including ${result.storageFiles} documents` : ', without document files'}.
          </p>
          {recorded && (mismatches.length === 0
            ? <p className="text-good">Record counts match what the backup job recorded on {when(recorded.finished_at)}.</p>
            : <p className="text-problem">Record counts differ from the job's record for: {mismatches.join(', ')}.</p>)}
          {result.rowCounts && (
            <Table head={['Records', 'Count']}>
              {Object.entries(result.rowCounts).map(([k, v]) => (
                <tr key={k}><Td>{k.replace(/_/g, ' ')}</Td><Td className="tabular">{v}</Td></tr>
              ))}
            </Table>
          )}
        </div>
      )}
    </Card>
  )
}
