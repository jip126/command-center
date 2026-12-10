import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { formatMoney } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { accountTypes, useFinancialAccounts, useSaveFinancialAccount, type FinancialAccount } from './api'
import { ImportDialog } from './ImportDialog'

const statusLabel: Record<string, string> = { manual: 'Manual', csv: 'CSV imports', plaid_active: 'Connected' }

export function FinancialAccounts() {
  const { businessId } = useParams()
  const accounts = useFinancialAccounts()
  const entities = useEntities()
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState<FinancialAccount | null>(null)
  const list = (accounts.data ?? []).filter((a) => !businessId || a.entity_id === businessId)
  const entityName = (id: string | null) => (id ? entities.data?.find((e) => e.id === id)?.legal_name : 'Personal')

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Financial accounts"
        subtitle="Bank accounts, cards and other money accounts. Only the last digits of account numbers are stored."
        actions={<Button onClick={() => setAdding(true)}>Add account</Button>} />
      <Card>
        <Table head={['Account', 'Type', 'Belongs to', 'Balance', 'Updates', '']}
          empty={accounts.isLoading ? 'Loading…' : list.length === 0 ? 'No accounts yet. Add your business checking account and card first.' : undefined}>
          {list.map((a) => (
            <tr key={a.id}>
              <Td><span className="font-medium">{a.nickname}</span>{a.mask && <span className="text-muted"> ··{a.mask}</span>}
                {a.institution && <div className="text-xs text-muted">{a.institution}</div>}</Td>
              <Td>{accountTypes.find(([k]) => k === a.account_type)?.[1]}</Td>
              <Td>{a.ownership === 'personal' ? <Badge>Personal</Badge> : entityName(a.entity_id)}</Td>
              <Td className="tabular">{a.current_balance_minor == null ? '—' : formatMoney(BigInt(a.current_balance_minor), a.currency)}</Td>
              <Td className="text-muted">{statusLabel[a.connection_status] ?? a.connection_status}</Td>
              <Td className="text-right"><Button variant="secondary" onClick={() => setImporting(a)}>Import CSV</Button></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {adding && <AddAccount defaultEntity={businessId} onClose={() => setAdding(false)} />}
      {importing && <ImportDialog account={importing} onClose={() => setImporting(null)} />}
    </div>
  )
}

function AddAccount({ defaultEntity, onClose }: { defaultEntity?: string; onClose: () => void }) {
  const entities = useEntities()
  const save = useSaveFinancialAccount()
  const [f, setF] = useState({ owner: defaultEntity ?? '', nickname: '', institution: '', account_type: 'checking', mask: '' })

  async function submit(e: FormEvent) {
    e.preventDefault()
    const personal = f.owner === 'personal'
    await save.mutateAsync({
      entity_id: personal ? null : f.owner, ownership: personal ? 'personal' : 'business', nickname: f.nickname.trim(),
      institution: f.institution.trim() || null, account_type: f.account_type, mask: f.mask.trim() || null,
    })
    onClose()
  }

  return (
    <Dialog open title="Add a financial account" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Belongs to" hint="Personal accounts are for business costs you pay yourself.">
          <Select required value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}
            options={[['', 'Choose…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const), ['personal', 'Personal (mine)']]} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Nickname"><Input required placeholder="e.g. Business checking" value={f.nickname} onChange={(e) => setF({ ...f, nickname: e.target.value })} /></Field>
          <Field label="Type"><Select options={accountTypes} value={f.account_type} onChange={(e) => setF({ ...f, account_type: e.target.value })} /></Field>
          <Field label="Institution"><Input value={f.institution} onChange={(e) => setF({ ...f, institution: e.target.value })} /></Field>
          <Field label="Last 4 digits"><Input inputMode="numeric" pattern="[0-9]{2,4}" maxLength={4} value={f.mask} onChange={(e) => setF({ ...f, mask: e.target.value })} /></Field>
        </div>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={save.isPending}>Add account</Button>
        </div>
      </form>
    </Dialog>
  )
}
