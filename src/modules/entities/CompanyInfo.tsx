import { useEffect, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { Button, Card, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { Registrations } from './Registrations'
import { useAddIdentifier, useEntity, useEntityTypes, useIdentifiers, useUpdateEntity } from './api'
import { formationStatuses, stages, type LegalEntity } from './types'

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'].map((m, i) => [String(i + 1), m] as const)

const identifierKinds = [['ein', 'EIN'], ['duns', 'DUNS number'], ['state_registration', 'State registration number'],
  ['state_tax_id', 'State tax ID'], ['other', 'Other']] as const

function mask(kind: string, value: string) {
  return kind === 'ein' ? `••-•••${value.slice(-4)}` : value
}

export function CompanyInfo() {
  const { businessId = '' } = useParams()
  const entity = useEntity(businessId)
  const types = useEntityTypes()
  const update = useUpdateEntity(businessId)
  const [f, setF] = useState<Partial<LegalEntity>>({})
  const [saved, setSaved] = useState(false)

  useEffect(() => { if (entity.data) setF(entity.data) }, [entity.data])
  if (!entity.data) return <p className="text-muted">Loading…</p>

  const set = (k: keyof LegalEntity) => (e: { target: { value: string } }) => { setSaved(false); setF({ ...f, [k]: e.target.value }) }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v)
    await update.mutateAsync({
      legal_name: f.legal_name, dba: blank(f.dba) as string | null, description: blank(f.description) as string | null,
      industry: blank(f.industry) as string | null, naics_code: blank(f.naics_code) as string | null,
      entity_type_id: blank(f.entity_type_id) as string | null, formation_status: f.formation_status, stage: f.stage,
      formation_date: blank(f.formation_date) as string | null,
      formation_jurisdiction: blank(f.formation_jurisdiction) as string | null,
      fiscal_year_end_month: Number(f.fiscal_year_end_month), reporting_basis: f.reporting_basis,
      website: blank(f.website) as string | null,
    })
    setSaved(true)
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Company information" subtitle="Changes are kept in the audit history." />
      <form onSubmit={submit}>
        <Card title="Identity">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Legal name"><Input required value={f.legal_name ?? ''} onChange={set('legal_name')} /></Field>
            <Field label="DBA (optional)"><Input value={f.dba ?? ''} onChange={set('dba')} /></Field>
            <Field label="Industry"><Input value={f.industry ?? ''} onChange={set('industry')} /></Field>
            <Field label="NAICS code" hint="2 to 6 digits"><Input value={f.naics_code ?? ''} onChange={set('naics_code')} inputMode="numeric" /></Field>
            <Field label="Website"><Input type="url" value={f.website ?? ''} onChange={set('website')} /></Field>
            <Field label="Stage"><Select options={stages} value={f.stage} onChange={set('stage')} /></Field>
            <div className="col-span-2"><Field label="Description"><TextArea value={f.description ?? ''} onChange={set('description')} /></Field></div>
          </div>
        </Card>
        <div className="h-6" />
        <Card title="Legal and accounting">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Legal status" hint="Becomes Formed when the articles are logged in Documents"><Select options={formationStatuses} value={f.formation_status} onChange={set('formation_status')} /></Field>
            <Field label="Entity type">
              <Select value={f.entity_type_id ?? ''} onChange={set('entity_type_id')}
                options={[['', 'Not decided'], ...(types.data ?? []).map((t) => [t.id, t.name] as const)]} />
            </Field>
            <Field label="Formation state or country"><Input value={f.formation_jurisdiction ?? ''} onChange={set('formation_jurisdiction')} /></Field>
            <Field label="Formation date"><Input type="date" value={f.formation_date ?? ''} onChange={set('formation_date')} /></Field>
            <Field label="Fiscal year ends in"><Select options={months} value={String(f.fiscal_year_end_month ?? 12)} onChange={set('fiscal_year_end_month')} /></Field>
            <Field label="Reporting basis" hint="Cash basis by default">
              <Select options={[['cash', 'Cash'], ['accrual', 'Accrual']]} value={f.reporting_basis} onChange={set('reporting_basis')} />
            </Field>
          </div>
          <ErrorNote error={update.error} />
          <div className="mt-5 flex items-center justify-end gap-3">
            {saved && <span className="text-sm text-good">Saved</span>}
            <Button type="submit" disabled={update.isPending}>Save changes</Button>
          </div>
        </Card>
      </form>
      <Identifiers entityId={businessId} />
      <Registrations />
    </div>
  )
}

function Identifiers({ entityId }: { entityId: string }) {
  const ids = useIdentifiers(entityId)
  const add = useAddIdentifier(entityId)
  const [f, setF] = useState({ kind: 'ein', value: '', jurisdiction: '' })
  const [shown, setShown] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    await add.mutateAsync({ kind: f.kind, value: f.value.trim(), jurisdiction: f.jurisdiction.trim() || null })
    setF({ kind: 'ein', value: '', jurisdiction: '' })
  }

  return (
    <Card title="Identifiers">
      <p className="-mt-2 mb-4 text-sm text-muted">EIN is masked here and left out of exports unless you choose to include it.</p>
      <Table head={['Type', 'Number', 'Jurisdiction', '']} empty={ids.data?.length === 0 ? 'None recorded. Not required until the business is formed.' : undefined}>
        {(ids.data ?? []).map((i) => (
          <tr key={i.id}>
            <Td>{identifierKinds.find(([k]) => k === i.kind)?.[1] ?? i.kind}</Td>
            <Td className="tabular font-mono">{shown === i.id ? i.value : mask(i.kind, i.value)}</Td>
            <Td>{i.jurisdiction ?? '—'}</Td>
            <Td className="text-right">
              {i.kind === 'ein' && (
                <Button variant="quiet" onClick={() => setShown(shown === i.id ? null : i.id)}>{shown === i.id ? 'Hide' : 'Show'}</Button>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      <form onSubmit={submit} className="mt-4 grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-3">
        <Field label="Type"><Select options={identifierKinds} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} /></Field>
        <Field label="Number"><Input required value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>
        <Field label="Jurisdiction"><Input placeholder="optional" value={f.jurisdiction} onChange={(e) => setF({ ...f, jurisdiction: e.target.value })} /></Field>
        <Button type="submit" variant="secondary" disabled={add.isPending}>Add</Button>
      </form>
      <ErrorNote error={add.error} />
    </Card>
  )
}
