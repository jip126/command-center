import { Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { useLedgerAccounts, useProducts } from './api'

export type ExpenseFieldValues = {
  entity: string; expenseAccount: string; product: string; vendor: string; ownerTreatment: '' | 'contribution' | 'due_to_owner'
}

/** The fields that decide how a cost is posted: whose cost, which category, which product. */
export const SHARED = 'shared'

export function ExpenseFields({ v, set, payerIsPersonal, allowShared = false }: {
  v: ExpenseFieldValues; set: (patch: Partial<ExpenseFieldValues>) => void; payerIsPersonal: boolean; allowShared?: boolean
}) {
  const entities = useEntities()
  const accounts = useLedgerAccounts()
  const products = useProducts()
  const shared = v.entity === SHARED
  // A shared cost is split across businesses; every business has the same chart, so the category is picked by code.
  const firstEntity = entities.data?.[0]?.id
  const categories = (accounts.data ?? []).filter((a) => a.entity_id === (shared ? firstEntity : v.entity) && a.account_type === 'expense')
    .map((a) => ({ ...a, id: shared ? a.code : a.id }))
  const entityProducts = (products.data ?? []).filter((p) => p.entity_id === v.entity)

  return (
    <div className="grid grid-cols-2 gap-4">
      <Field label="Whose cost is this?">
        <Select required value={v.entity} onChange={(e) => set({ entity: e.target.value, expenseAccount: '', product: '' })}
          options={[['', 'Choose a business…'], ...(allowShared ? [[SHARED, 'Shared expense (all businesses)'] as const] : []),
                    ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
      </Field>
      <Field label="Category">
        <Select required value={v.expenseAccount} onChange={(e) => set({ expenseAccount: e.target.value })} disabled={!v.entity}
          options={[['', 'Choose…'], ...categories.map((a) => [a.id, a.name] as const)]} />
      </Field>
      <Field label="Vendor"><Input value={v.vendor} onChange={(e) => set({ vendor: e.target.value })} /></Field>
      <Field label="Product (optional)">
        <Select value={v.product} onChange={(e) => set({ product: e.target.value })} disabled={!v.entity || shared}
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
