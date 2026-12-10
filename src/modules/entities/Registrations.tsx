import { useEffect, useState, type FormEvent } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { formatMoney, parseMoney } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, Select, Table, Td, TextArea } from '../../ui/kit'
import { formatDate } from '../../lib/dates'
import { useRegistrations, useSaveRegistration } from './api'
import { labelOf, registrationKinds, registrationStatuses, type Registration } from './types'

const tone = (s: string) =>
  s === 'active' ? 'good' : s === 'expired' ? 'problem' : s === 'in_progress' || s === 'not_started' ? 'attention' : 'neutral'

export function Registrations() {
  const { businessId = '' } = useParams()
  const regs = useRegistrations(businessId)
  const [editing, setEditing] = useState<Partial<Registration> | null>(null)
  const list = regs.data ?? []
  const { hash } = useLocation()
  useEffect(() => {
    if (hash === '#filings' && !regs.isLoading) document.getElementById('filings')?.scrollIntoView({ behavior: 'smooth' })
  }, [hash, regs.isLoading])

  return (
    <div id="filings" className="mt-6">
      <Card title="Filings and renewals" actions={<Button variant="secondary" onClick={() => setEditing({ kind: 'formation', status: 'unknown' })}>Add filing</Button>}>
        <p className="mb-3 text-sm text-muted">Formation, annual reports, other-state registrations, tax accounts, licenses and permits, with their due dates. One row per state and obligation.</p>
        <Table head={['Jurisdiction', 'Type', 'Number', 'Status', 'Next due', 'Fee']}
          empty={regs.isLoading ? 'Loading…' : list.length === 0 ? 'No filings recorded yet.' : undefined}>
          {list.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-stone-50" onClick={() => setEditing(r)}>
              <Td className="font-medium">{r.jurisdiction}</Td>
              <Td>{r.name || labelOf(registrationKinds, r.kind)}</Td>
              <Td className="tabular">{r.registration_number ?? '—'}</Td>
              <Td><Badge tone={tone(r.status)}>{labelOf(registrationStatuses, r.status)}</Badge></Td>
              <Td>{formatDate(r.due_date ?? r.renewal_date)}</Td>
              <Td className="tabular">{r.fee_minor == null ? '—' : formatMoney(BigInt(r.fee_minor))}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {editing && <RegistrationDialog entityId={businessId} value={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function RegistrationDialog({ entityId, value, onClose }: { entityId: string; value: Partial<Registration>; onClose: () => void }) {
  const save = useSaveRegistration(entityId)
  const [f, setF] = useState({
    jurisdiction: value.jurisdiction ?? '', kind: value.kind ?? 'formation', name: value.name ?? '',
    registration_number: value.registration_number ?? '', status: value.status ?? 'unknown',
    registered_on: value.registered_on ?? '', due_date: value.due_date ?? '', renewal_date: value.renewal_date ?? '',
    fee: value.fee_minor == null ? '' : formatMoney(BigInt(value.fee_minor)), notes: value.notes ?? '',
  })
  const [feeError, setFeeError] = useState('')
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const orNull = (s: string) => (s.trim() === '' ? null : s.trim())

  async function submit(e: FormEvent) {
    e.preventDefault()
    let fee: string | null = null
    try {
      fee = f.fee.trim() ? parseMoney(f.fee).toString() : null
    } catch {
      return setFeeError('Enter an amount like 125.00')
    }
    await save.mutateAsync({
      id: value.id, jurisdiction: f.jurisdiction.trim().toUpperCase(), kind: f.kind, name: orNull(f.name),
      registration_number: orNull(f.registration_number), status: f.status, registered_on: orNull(f.registered_on),
      due_date: orNull(f.due_date), renewal_date: orNull(f.renewal_date),
      fee_minor: fee as unknown as number | null, notes: orNull(f.notes),
    })
    onClose()
  }

  return (
    <Dialog open title={value.id ? 'Edit registration' : 'Add registration'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Jurisdiction" hint="State code or country"><Input required value={f.jurisdiction} onChange={set('jurisdiction')} /></Field>
          <Field label="Type"><Select options={registrationKinds} value={f.kind} onChange={set('kind')} /></Field>
          <Field label="Name (optional)" hint="e.g. City business license"><Input value={f.name} onChange={set('name')} /></Field>
          <Field label="Number"><Input value={f.registration_number} onChange={set('registration_number')} /></Field>
          <Field label="Status"><Select options={registrationStatuses} value={f.status} onChange={set('status')} /></Field>
          <Field label="Filing fee"><Input inputMode="decimal" placeholder="0.00" value={f.fee}
            onChange={(e) => { setFeeError(''); set('fee')(e) }} /></Field>
          <Field label="Registered on"><Input type="date" value={f.registered_on} onChange={set('registered_on')} /></Field>
          <Field label="Due date"><Input type="date" value={f.due_date} onChange={set('due_date')} /></Field>
          <Field label="Renewal date"><Input type="date" value={f.renewal_date} onChange={set('renewal_date')} /></Field>
        </div>
        <Field label="Notes"><TextArea value={f.notes} onChange={set('notes')} /></Field>
        {feeError && <p className="text-sm text-problem">{feeError}</p>}
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  )
}
