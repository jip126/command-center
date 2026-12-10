import { Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { useLedgerAccounts, useProducts } from './api'

export type ExpenseFieldValues = {
  entity: string; expenseAccount: string; product: string; vendor: string; ownerTreatment: '' | 'contribution' | 'due_to_owner'
}

/** The fields that decide how a cost is posted: whose cost, which category, which product. */
export function ExpenseFields({ v, set, payerIsPersonal }: {
  v: ExpenseFieldValues; set: (patch: Partial<ExpenseFieldValues>) => void; payerIsPersonal: boolean
}) {
  const entities = useEntities()
  const accounts = useLedgerAccounts()
  const products = useProducts()
  const categories = (accounts.data ?? []).filter((a) => a.entity_id === v.entity && a.account_type === 'expense')
  const entityProducts = (products.data ?? []).filter((p) => p.entity_id === v.entity)

  return (
    <div className="grid grid-cols-2 gap-4">
      <Field label="Whose cost is this?">
        <Select required value={v.entity} onChange={(e) => set({ entity: e.target.value, expenseAccount: '', product: '' })}
          options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
      </Field>
      <Field label="Category">
        <Select required value={v.expenseAccount} onChange={(e) => set({ expenseAccount: e.target.value })} disabled={!v.entity}
          options={[['', 'Choose…'], ...categories.map((a) => [a.id, `${a.code} ${a.name}`] as const)]} />
      </Field>
      <Field label="Vendor"><Input value={v.vendor} onChange={(e) => set({ vendor: e.target.value })} /></Field>
      <Field label="Product (optional)">
        <Select value={v.product} onChange={(e) => set({ product: e.target.value })} disabled={!v.entity}
          options={[['', 'Whole business'], ...entityProducts.map((p) => [p.id, p.name] as const)]} />
      </Field>
      {payerIsPersonal && (
        <div className="col-span-2">
          <Field label="You paid this personally. How should the business record it?"
            hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
            <Select required value={v.ownerTreatment} onChange={(e) => set({ ownerTreatment: e.target.value as ExpenseFieldValues['ownerTreatment'] })}
              options={[['', 'Choose…'], ['contribution', 'Owner contribution (money put into the business)'],
                        ['due_to_owner', 'Owed back to me (reimbursement or loan)']]} />
          </Field>
        </div>
      )}
    </div>
  )
}
