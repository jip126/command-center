import { Field, Input, Select } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { notYetFormed } from '../entities/types'
import { useLedgerAccounts } from './api'
import { SHARED } from './businessPick'

export { SHARED }

export type ExpenseFieldValues = {
  entity: string; expenseAccount: string; product: string; vendor: string; ownerTreatment: '' | 'contribution' | 'due_to_owner'
}

/**
 * The fields that decide how a cost is posted: whose cost, which category, which vendor.
 * With `hideEntity`, the business is picked elsewhere (BusinessPicker). With `date`,
 * only businesses formed by then can be chosen.
 */
export function ExpenseFields({ v, set, payerIsPersonal, allowShared = false, hideEntity = false, date }: {
  v: ExpenseFieldValues; set: (patch: Partial<ExpenseFieldValues>) => void; payerIsPersonal: boolean; allowShared?: boolean
  hideEntity?: boolean; date?: string
}) {
  const entities = useEntities()
  const accounts = useLedgerAccounts()
  const shared = v.entity === SHARED
  // A shared cost is split across businesses and its category is picked by code, so
  // list every expense category any business has (not just the first business's,
  // which may have none, e.g. a holding company).
  const expense = (accounts.data ?? []).filter((a) => a.account_type === 'expense')
  const categories = shared
    ? [...new Map(expense.map((a) => [a.code, { ...a, id: a.code }])).values()].sort((a, b) => a.code.localeCompare(b.code))
    : expense.filter((a) => a.entity_id === v.entity)

  return (
    <div className="grid grid-cols-2 gap-4">
      {!hideEntity && <Field label="Whose cost is this?">
        <Select required value={v.entity} onChange={(e) => set({ entity: e.target.value, expenseAccount: '', product: '' })}
          options={[['', 'Choose a business…'], ...(allowShared ? [[SHARED, 'Shared expense (all businesses)'] as const] : []),
                    ...(entities.data ?? []).filter((x) => !date || x.id === v.entity || !notYetFormed(x, date, entities.data))
                      .map((x) => [x.id, x.legal_name] as const)]} />
      </Field>}
      <div className={hideEntity ? 'col-span-2' : ''}><Field label="Category">
        <Select required value={v.expenseAccount} onChange={(e) => set({ expenseAccount: e.target.value })} disabled={!v.entity}
          options={[['', 'Choose…'], ...categories.map((a) => [a.id, a.name] as const)]} />
      </Field></div>
      <div className="col-span-2"><Field label="Vendor"><Input value={v.vendor} onChange={(e) => set({ vendor: e.target.value })} /></Field></div>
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
