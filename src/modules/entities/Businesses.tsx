import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Badge, Button, Card, PageHeader, Table, Td } from '../../ui/kit'
import { useEntities, useEntityTypes } from './api'
import { NewBusinessDialog } from './NewBusiness'
import { formationLabel, stageLabel } from './types'

export function Businesses() {
  const entities = useEntities()
  const types = useEntityTypes()
  const [params, setParams] = useSearchParams()
  const [addingState, setAdding] = useState(false)
  const adding = addingState || params.get('new') === '1'
  const typeName = (id: string | null) => types.data?.find((t) => t.id === id)?.name ?? '—'
  const list = entities.data ?? []

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Businesses" subtitle="Each business keeps its own records, ledger and documents."
        actions={<Button onClick={() => setAdding(true)}>Add business</Button>} />
      <Card>
        <Table head={['Name', 'Stage', 'Legal status', 'Entity type', 'Formed in']}
          empty={entities.isLoading ? 'Loading…' : list.length === 0 ? 'No businesses yet.' : undefined}>
          {list.map((e) => (
            <tr key={e.id} className="hover:bg-stone-50">
              <Td><Link to={`/b/${e.id}`} className="font-medium text-accent hover:underline">{e.legal_name}</Link></Td>
              <Td><Badge tone="accent">{stageLabel(e.stage)}</Badge></Td>
              <Td>{formationLabel(e.formation_status)}</Td>
              <Td>{typeName(e.entity_type_id)}</Td>
              <Td>{e.formation_jurisdiction ?? '—'}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      <NewBusinessDialog open={adding} onClose={() => { setAdding(false); if (params.has('new')) setParams({}) }} />
    </div>
  )
}
