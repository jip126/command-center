import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Dialog, ErrorNote, Field, Input, Select } from '../../ui/kit'
import { useCreateEntity, useEntityTypes } from './api'
import { formationStatuses, stages } from './types'

export function NewBusinessDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const types = useEntityTypes()
  const create = useCreateEntity()
  const navigate = useNavigate()
  const [f, setF] = useState({ legal_name: '', stage: 'development', formation_status: 'not_formed', entity_type_code: '',
                               jurisdiction: '', formation_date: '' })
  const formed = f.formation_status === 'formed' || f.formation_status === 'dissolved'

  async function submit(e: FormEvent) {
    e.preventDefault()
    const id = await create.mutateAsync({
      legal_name: f.legal_name.trim(), stage: f.stage, formation_status: f.formation_status,
      entity_type_code: f.entity_type_code || null, jurisdiction: f.jurisdiction.trim() || null,
      formation_date: f.formation_date || null,
    })
    onClose()
    navigate(`/b/${id}/company`)
  }

  return (
    <Dialog open={open} title="Add a business" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" hint="The legal name, or a working name if it is not formed yet.">
          <Input required value={f.legal_name} onChange={(e) => setF({ ...f, legal_name: e.target.value })} autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Stage">
            <Select options={stages} value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })} />
          </Field>
          <Field label="Legal status">
            <Select options={formationStatuses} value={f.formation_status}
              onChange={(e) => setF({ ...f, formation_status: e.target.value })} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label={formed ? 'Entity type' : 'Entity type (optional)'}>
            <Select required={formed} value={f.entity_type_code} onChange={(e) => setF({ ...f, entity_type_code: e.target.value })}
              options={[['', 'Not decided'], ...(types.data ?? []).map((t) => [t.code, t.name] as const)]} />
          </Field>
          <Field label={formed ? 'Formation state' : 'Formation state (optional)'}>
            <Input required={formed} placeholder="e.g. FL" value={f.jurisdiction}
              onChange={(e) => setF({ ...f, jurisdiction: e.target.value })} />
          </Field>
        </div>
        {formed && (
          <Field label="Formation date (optional)">
            <Input type="date" value={f.formation_date} onChange={(e) => setF({ ...f, formation_date: e.target.value })} />
          </Field>
        )}
        <ErrorNote error={create.error} />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={create.isPending}>Add business</Button>
        </div>
      </form>
    </Dialog>
  )
}
