import { useMemo, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { formatDate, today } from '../../lib/dates'
import { useAddOwnership, useAddPerson, useCloseOwnership, useOwnership, useParties } from './api'
import type { OwnershipInterest } from './types'

const activeOn = (o: OwnershipInterest, d: string) => o.effective_from <= d && (!o.effective_to || o.effective_to > d)

export function Ownership() {
  const { businessId = '' } = useParams()
  const ownership = useOwnership(businessId)
  const parties = useParties()
  const [asOf, setAsOf] = useState(today())
  const [adding, setAdding] = useState(false)
  const [closing, setClosing] = useState<OwnershipInterest | null>(null)
  const name = (id: string) => parties.data?.find((p) => p.id === id)?.display_name ?? 'Unknown owner'
  const rows = ownership.data ?? []
  const current = useMemo(() => (ownership.data ?? []).filter((o) => activeOn(o, asOf)), [ownership.data, asOf])
  // Percentages are summed as integer ten-thousandths of a percent, so 33.3333 x 3 is not off by float error.
  const totalBp = current.reduce((s, o) => s + Math.round(Number(o.economic_pct) * 10000), 0)

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Ownership"
        subtitle="Changes close the old record and add a new one, so history is never lost. Ownership changes never move money or records."
        actions={<Button onClick={() => setAdding(true)}>Record ownership</Button>} />
      <Card title="Owners on a date" actions={<Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="w-44" />}>
        <Table head={['Owner', 'Economic', 'Voting', 'Class', 'Since']}
          empty={current.length === 0 ? 'No ownership recorded for this date.' : undefined}>
          {current.map((o) => (
            <tr key={o.id}>
              <Td className="font-medium">{name(o.owner_party_id)}</Td>
              <Td className="tabular">{Number(o.economic_pct)}%</Td>
              <Td className="tabular">{o.voting_pct == null ? '—' : `${Number(o.voting_pct)}%`}</Td>
              <Td>{o.interest_class}</Td>
              <Td>{formatDate(o.effective_from)}</Td>
            </tr>
          ))}
        </Table>
        {current.length > 0 && totalBp !== 1_000_000 && (
          <p className="mt-3 text-sm text-attention">
            Economic ownership on this date totals {totalBp / 10000}%. This may mean a record is missing.
          </p>
        )}
      </Card>
      <Card title="History">
        <Table head={['Owner', 'Economic', 'From', 'To', '']} empty={rows.length === 0 ? 'No history yet.' : undefined}>
          {rows.map((o) => (
            <tr key={o.id}>
              <Td>{name(o.owner_party_id)}</Td>
              <Td className="tabular">{Number(o.economic_pct)}%</Td>
              <Td>{formatDate(o.effective_from)}</Td>
              <Td>{o.effective_to ? formatDate(o.effective_to) : <Badge tone="good">Current</Badge>}</Td>
              <Td className="text-right">{!o.effective_to && <Button variant="quiet" onClick={() => setClosing(o)}>End</Button>}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {adding && <AddOwnership entityId={businessId} onClose={() => setAdding(false)} />}
      {closing && <CloseOwnership entityId={businessId} interest={closing} onClose={() => setClosing(null)} />}
    </div>
  )
}

function AddOwnership({ entityId, onClose }: { entityId: string; onClose: () => void }) {
  const parties = useParties()
  const add = useAddOwnership(entityId)
  const addPerson = useAddPerson()
  const [f, setF] = useState({ owner: '', newPerson: '', economic: '100', voting: '100', cls: 'membership', from: today(), notes: '' })
  const options = (parties.data ?? []).filter((p) => p.id !== entityId)
    .map((p) => [p.id, `${p.display_name}${p.kind === 'entity' ? ' (company)' : ''}`] as const)

  async function submit(e: FormEvent) {
    e.preventDefault()
    let owner = f.owner
    if (owner === 'new') owner = (await addPerson.mutateAsync(f.newPerson.trim())).id
    await add.mutateAsync({ owner_party_id: owner, economic_pct: f.economic, voting_pct: f.voting.trim() || null,
                            interest_class: f.cls, effective_from: f.from, notes: f.notes.trim() || null })
    onClose()
  }

  return (
    <Dialog open title="Record ownership" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Owner">
          <Select required value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}
            options={[['', 'Choose…'], ...options, ['new', '+ Add a person']]} />
        </Field>
        {f.owner === 'new' && (
          <Field label="Person's full name"><Input required value={f.newPerson} onChange={(e) => setF({ ...f, newPerson: e.target.value })} /></Field>
        )}
        <div className="grid grid-cols-3 gap-4">
          <Field label="Economic %"><Input required inputMode="decimal" pattern="\d{1,3}(\.\d{1,6})?" value={f.economic} onChange={(e) => setF({ ...f, economic: e.target.value })} /></Field>
          <Field label="Voting %"><Input inputMode="decimal" pattern="\d{1,3}(\.\d{1,6})?" value={f.voting} onChange={(e) => setF({ ...f, voting: e.target.value })} /></Field>
          <Field label="Effective from"><Input type="date" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        </div>
        <Field label="Interest class"><Input value={f.cls} onChange={(e) => setF({ ...f, cls: e.target.value })} /></Field>
        <Field label="Notes"><TextArea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <ErrorNote error={add.error ?? addPerson.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={add.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  )
}

function CloseOwnership({ entityId, interest, onClose }: { entityId: string; interest: OwnershipInterest; onClose: () => void }) {
  const close = useCloseOwnership(entityId)
  const [date, setDate] = useState(today())
  async function submit(e: FormEvent) {
    e.preventDefault()
    await close.mutateAsync({ id: interest.id, effective_to: date })
    onClose()
  }
  return (
    <Dialog open title="End this ownership" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">The record stays in history with this end date. Record the new owner separately.</p>
        <Field label="Last day plus one (end date)"><Input type="date" required min={interest.effective_from} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <ErrorNote error={close.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={close.isPending}>End ownership</Button>
        </div>
      </form>
    </Dialog>
  )
}
