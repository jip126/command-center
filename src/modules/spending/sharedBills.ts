import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'
import { allocate, type Cents } from '../../lib/money'

export type SharedBill = {
  id: string; name: string; vendor: string | null; category_code: string; typical_amount_minor: number | null
  billing_frequency: string; next_due_date: string | null; paying_financial_account_id: string | null
  split_method: 'equal' | 'percent'; status: 'active' | 'paused' | 'ended'; notes: string | null
  shared_bill_members: { entity_id: string; weight: number }[]
}
export type SharedBillPayment = { id: string; bill_id: string; paid_on: string; amount_minor: number; source_transaction_id: string; voided_at: string | null }
/** Quick picks: each kind of shared bill and the category it posts to in every business. */
export const billKinds = [
  { code: '7410', label: 'Phone' },
  { code: '7420', label: 'Internet' },
  { code: '7430', label: 'AI tools' },
  { code: '7440', label: 'Electricity, heating and air' },
  { code: '7450', label: 'Water, sewer and trash' },
  { code: '7400', label: 'Office rent' },
  { code: '7490', label: 'Other utility' },
] as const

export const billFrequencies = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Yearly'], ['weekly', 'Weekly'], ['other', 'Irregular']] as const

/** Splits an amount by weights to the cent, the same way the database does (largest remainder). */
export function splitByWeights(total: Cents, weights: number[]): Cents[] {
  // Weights carry up to 4 decimals; scale to whole numbers for exact integer math.
  return allocate(total, weights.map((w) => BigInt(Math.round(w * 10000))))
}

/** Each member's share of an amount, matching pay_shared_bill exactly (ties broken by business id). */
export function sharesOf(total: Cents, members: { entity_id: string; weight: number }[]): Map<string, Cents> {
  if (!members.length) return new Map()
  const ordered = [...members].sort((a, b) => (a.entity_id < b.entity_id ? -1 : 1))
  const parts = splitByWeights(total, ordered.map((m) => m.weight))
  return new Map(ordered.map((m, i) => [m.entity_id, parts[i]]))
}

/** Rough monthly cost of a bill, for summaries. */
export function monthlyOf(amount: Cents, frequency: string): Cents {
  switch (frequency) {
    case 'annual': return amount / 12n
    case 'quarterly': return amount / 3n
    case 'weekly': return (amount * 52n) / 12n
    default: return amount
  }
}

const keys = ['shared_bills', 'shared_bill_payments', 'shared_bill_shares', 'transactions', 'expenses', 'financial_accounts', 'tasks']
const invalidate = (qc: ReturnType<typeof useQueryClient>) => { for (const k of keys) void qc.invalidateQueries({ queryKey: [k] }) }

export const useSharedBills = () =>
  useQuery({
    queryKey: ['shared_bills'],
    queryFn: () => unwrap<SharedBill[]>(db().from('shared_bills').select('*, shared_bill_members(entity_id, weight)').order('name')),
  })

export const useSharedBillPayments = (billId?: string) =>
  useQuery({
    queryKey: ['shared_bill_payments', billId],
    enabled: !!billId,
    queryFn: () => unwrap<SharedBillPayment[]>(db().from('shared_bill_payments').select('*').eq('bill_id', billId!).order('paid_on', { ascending: false }).limit(24)),
  })

export type SharedBillInput = Omit<SharedBill, 'id' | 'shared_bill_members'> & { id?: string; members: { entity_id: string; weight: number }[] }

export function useSaveSharedBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, members, ...row }: SharedBillInput) => {
      const saved = id
        ? await unwrap<{ id: string }>(db().from('shared_bills').update(row).eq('id', id).select('id').single())
        : await unwrap<{ id: string }>(db().from('shared_bills').insert(row).select('id').single())
      // Replace who shares it: drop the ones taken off, then add or update the rest.
      const keep = members.map((m) => m.entity_id)
      if (id) {
        let del = db().from('shared_bill_members').delete().eq('bill_id', saved.id)
        if (keep.length) del = del.not('entity_id', 'in', `(${keep.join(',')})`)
        await unwrap(del)
      }
      if (members.length) {
        await unwrap(db().from('shared_bill_members').upsert(members.map((m) => ({ bill_id: saved.id, ...m })), { onConflict: 'bill_id,entity_id' }))
      }
      return saved.id
    },
    onSuccess: () => invalidate(qc),
  })
}

export function usePaySharedBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { bill: string; date: string; amountMinor: Cents; account: string; ownerTreatment: string | null }) => {
      const paymentId = await unwrap<string>(db().rpc('pay_shared_bill', {
        p_bill: p.bill, p_date: p.date, p_amount_minor: p.amountMinor.toString(), p_account: p.account, p_owner_treatment: p.ownerTreatment,
      }))
      // Each business's posted share, so a receipt can be attached to all of them.
      const pay = await unwrap<{ source_transaction_id: string }>(db().from('shared_bill_payments').select('source_transaction_id').eq('id', paymentId).single())
      const lines = await unwrap<{ id: string; entity_id: string }[]>(db().from('expense_details').select('id, entity_id')
        .eq('source_transaction_id', pay.source_transaction_id).eq('status', 'posted'))
      return { paymentId, lines }
    },
    onSuccess: () => invalidate(qc),
  })
}

export function useVoidSharedBillPayment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(db().rpc('void_shared_bill_payment', { p_payment: id })),
    onSuccess: () => invalidate(qc),
  })
}
