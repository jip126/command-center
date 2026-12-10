import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { formatMoney } from '../../lib/money'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, Select, Table, Td } from '../../ui/kit'
import { useAddProduct, useExpenses, useProducts } from './api'

const types = [['game', 'Game'], ['app', 'App'], ['website', 'Website'], ['service', 'Service'], ['location', 'Location'], ['other', 'Other']] as const
const stages = [['idea', 'Idea'], ['in_development', 'In development'], ['testing', 'Testing'], ['launched', 'Launched'], ['paused', 'Paused'], ['retired', 'Retired']] as const

export function Products() {
  const { businessId = '' } = useParams()
  const products = useProducts()
  const expenses = useExpenses(businessId)
  const [adding, setAdding] = useState(false)
  const list = (products.data ?? []).filter((p) => p.entity_id === businessId)
  const spent = (id: string) => (expenses.data ?? []).filter((e) => e.product_id === id).reduce((s, e) => s + BigInt(e.amount_minor), 0n)

  return (
    <div>
      <Card title="Products and projects" actions={<Button onClick={() => setAdding(true)}>Add product</Button>}>
        <p className="-mt-2 mb-3 text-sm text-muted">Subscription types, add-ons and expenses can be tied to a product to see what each one earns and costs.</p>
        <Table head={['Name', 'Type', 'Stage', 'Spent to date']}
          empty={products.isLoading ? 'Loading…' : list.length === 0 ? 'No products yet.' : undefined}>
          {list.map((p) => (
            <tr key={p.id}>
              <Td className="font-medium">{p.name}</Td>
              <Td>{types.find(([k]) => k === p.product_type)?.[1]}</Td>
              <Td><Badge>{stages.find(([k]) => k === p.development_status)?.[1] ?? p.development_status}</Badge></Td>
              <Td className="tabular">{formatMoney(spent(p.id))}</Td>
            </tr>
          ))}
        </Table>
      </Card>
      {adding && <AddProduct entityId={businessId} onClose={() => setAdding(false)} />}
    </div>
  )
}

function AddProduct({ entityId, onClose }: { entityId: string; onClose: () => void }) {
  const add = useAddProduct()
  const [f, setF] = useState({ name: '', product_type: 'app', development_status: 'idea', launch_date: '' })

  async function submit(e: FormEvent) {
    e.preventDefault()
    await add.mutateAsync({ entity_id: entityId, name: f.name.trim(), product_type: f.product_type,
      development_status: f.development_status, launch_date: f.launch_date || null })
    onClose()
  }

  return (
    <Dialog open title="Add product or project" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type"><Select value={f.product_type} onChange={(e) => setF({ ...f, product_type: e.target.value })} options={types} /></Field>
          <Field label="Stage"><Select value={f.development_status} onChange={(e) => setF({ ...f, development_status: e.target.value })} options={stages} /></Field>
        </div>
        <Field label="Launch date" hint="Optional"><Input type="date" value={f.launch_date} onChange={(e) => setF({ ...f, launch_date: e.target.value })} /></Field>
        <ErrorNote error={add.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={add.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  )
}
