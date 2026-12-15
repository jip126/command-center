import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'
import { Badge, Button, Card, PageHeader } from '../../ui/kit'
import { useFinancialAccounts } from '../spending/api'
import { useNextSteps } from '../tasks/nextSteps'
import { useEntities, useEntityTypes } from './api'
import { NewBusinessDialog } from './NewBusiness'
import { formationLabel, stageLabel, type Identifier } from './types'

const useDunsNumbers = () =>
  useQuery({
    queryKey: ['identifiers', 'duns'],
    queryFn: () => unwrap<Identifier[]>(db().from('entity_identifiers').select('*').eq('kind', 'duns')),
  })

// Short names keep the columns close together.
const shortType = (name: string) =>
  name === 'Limited liability company' ? 'LLC' : name

const th = 'px-2 py-1.5 font-medium whitespace-nowrap'
const td = 'px-2 py-1.5 align-top'

export function Businesses() {
  const entities = useEntities()
  const types = useEntityTypes()
  const duns = useDunsNumbers()
  const accounts = useFinancialAccounts()
  const [params, setParams] = useSearchParams()
  const [addingState, setAdding] = useState(false)
  const adding = addingState || params.get('new') === '1'
  const typeName = (id: string | null) => { const n = types.data?.find((t) => t.id === id)?.name; return n ? shortType(n) : '—' }
  const list = entities.data ?? []
  const { next, isLoading: stepsLoading } = useNextSteps(list)
  const dunsFor = (id: string) => duns.data?.find((i) => i.entity_id === id)?.value
  const checkingFor = (id: string) => (accounts.data ?? []).filter((a) =>
    a.entity_id === id && a.account_type === 'checking' && a.is_active)
  const missing = <span className="text-muted">—</span>

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Businesses" subtitle="Each business keeps its own records, ledger and documents."
        actions={<Button onClick={() => setAdding(true)}>Add business</Button>} />
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-muted">
                {['Name', 'Stage', 'Legal status', 'Type', 'State', 'DUNS number', 'Checking account', 'Next step']
                  .map((h) => <th key={h} className={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.map((e) => {
                const step = next.get(e.id)
                const checking = checkingFor(e.id)
                return (
                  <tr key={e.id} className="hover:bg-stone-50">
                    <td className={`${td} whitespace-nowrap`}><Link to={`/b/${e.id}`} className="font-medium text-accent hover:underline">{e.legal_name}</Link></td>
                    <td className={`${td} whitespace-nowrap`}><Badge tone="accent">{stageLabel(e.stage)}</Badge></td>
                    <td className={`${td} whitespace-nowrap`}>{formationLabel(e.formation_status)}</td>
                    <td className={`${td} whitespace-nowrap`}>{typeName(e.entity_type_id)}</td>
                    <td className={td}>{e.formation_jurisdiction ?? '—'}</td>
                    <td className={`${td} tabular whitespace-nowrap`}>{dunsFor(e.id) ?? missing}</td>
                    <td className={`${td} tabular whitespace-nowrap`}>
                      {checking.length === 0 ? missing : checking.map((a) => (
                        <div key={a.id}>{a.institution ?? a.nickname} {a.mask ? `••${a.mask}` : <span className="text-muted">(no number)</span>}</div>
                      ))}
                    </td>
                    <td className={td}>
                      {step
                        ? <Link to={`/b/${e.id}/blockers`} className="hover:text-accent">{step.title}</Link>
                        : <span className="text-muted">{stepsLoading ? '—' : 'Nothing open'}</span>}
                      {step?.status === 'blocked' && <span className="ml-2"><Badge tone="problem">Blocked</Badge></span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {(entities.isLoading || list.length === 0) &&
            <p className="px-2 py-8 text-center text-sm text-muted">{entities.isLoading ? 'Loading…' : 'No businesses yet.'}</p>}
        </div>
      </Card>
      <NewBusinessDialog open={adding} onClose={() => { setAdding(false); if (params.has('new')) setParams({}) }} />
    </div>
  )
}
