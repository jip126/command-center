import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'
import type { Cents } from '../../lib/money'

export type SharedBill = {
  id: string; name: string; vendor: string | null; category_code: string; typical_amount_minor: number | null
  billing_frequency: string; next_due_date: string | null; paying_financial_account_id: string | null
  split_method: 'equal' | 'percent'; status: 'active' | 'paused' | 'ended'; notes: string | null; created_at?: string
  /** First of the month the bill begins; earlier months are never flagged as missing. */
  tracked_since: string; needs_bill: boolean
  shared_bill_members: { entity_id: string; weight: number }[]
}
export type SharedBillPayment = { payment_id: string; bill_id: string; period_month: string; paid_on: string; amount_minor: number
  source_transaction_id: string; voided_at: string | null; has_bill: boolean; replaced_by: string | null
  financial_account_id: string | null; owner_treatment: string | null; bill_document_id?: string | null
  /** The business the payment went to. */
  entity_id?: string | null }
/** Quick picks: each kind of shared bill and the category it posts to in every business. */
export const billKinds = [
  { code: '7410', label: 'Phone' },
  { code: '7420', label: 'Internet' },
  { code: '7430', label: 'AI tools' },
  { code: '7440', label: 'Electricity' },
  { code: '7460', label: 'Heating' },
  { code: '7450', label: 'Water, sewer and trash' },
  { code: '7400', label: 'Office rent' },
  { code: '7490', label: 'Other utility' },
] as const

export const billFrequencies = [['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annual', 'Yearly'], ['weekly', 'Weekly'], ['other', 'Irregular']] as const

/** Rough monthly cost of a bill, for summaries. */
export function monthlyOf(amount: Cents, frequency: string): Cents {
  switch (frequency) {
    case 'annual': return amount / 12n
    case 'quarterly': return amount / 3n
    case 'weekly': return (amount * 52n) / 12n
    default: return amount
  }
}

const keys = ['shared_bills', 'shared_bill_payments', 'shared_bill_history', 'shared_bill_shares', 'transactions', 'expenses', 'financial_accounts', 'tasks', 'notifications']
const invalidate = (qc: ReturnType<typeof useQueryClient>) => { for (const k of keys) void qc.invalidateQueries({ queryKey: [k] }) }

export const useSharedBills = () =>
  useQuery({
    queryKey: ['shared_bills'],
    queryFn: () => unwrap<SharedBill[]>(db().from('shared_bills').select('*, shared_bill_members(entity_id, weight)').order('name')),
  })

/** Payments of every shared bill from a month on (first of month, YYYY-MM-01), with whether the bill is attached. */
export const useSharedBillPayments = (fromMonth: string) =>
  useQuery({
    queryKey: ['shared_bill_payments', fromMonth],
    queryFn: () => unwrap<SharedBillPayment[]>(db().from('shared_bill_payment_status').select('*').gte('period_month', fromMonth)
      .is('voided_at', null).is('replaced_by', null).order('paid_on', { ascending: false })),
  })

/** Which payments came from a CODB bill: source transaction id -> bill name. */
export const useCodbTransactions = () =>
  useQuery({
    queryKey: ['shared_bill_payments', 'by_transaction'],
    queryFn: async () => {
      const rows = await unwrap<{ source_transaction_id: string; shared_bills: { name: string } | null }[]>(
        db().from('shared_bill_payments').select('source_transaction_id, shared_bills(name)'))
      return new Map(rows.map((r) => [r.source_transaction_id, r.shared_bills?.name ?? 'CODB bill']))
    },
  })

export const useBillPaymentHistory = (billId: string) =>
  useQuery({
    queryKey: ['shared_bill_history', billId],
    queryFn: () => unwrap<SharedBillPayment[]>(db().from('shared_bill_payment_status').select('*').eq('bill_id', billId).is('replaced_by', null)
      .order('period_month', { ascending: false }).order('paid_on', { ascending: false }).limit(36)),
  })

/** The posted line of a payment, so the bill can be attached to it. */
export async function paymentLines(sourceTransactionId: string) {
  return unwrap<{ id: string; entity_id: string }[]>(db().from('expense_details').select('id, entity_id')
    .eq('source_transaction_id', sourceTransactionId).eq('status', 'posted'))
}

export type SharedBillInput = Omit<SharedBill, 'id' | 'shared_bill_members'> & { id?: string; members: { entity_id: string; weight: number }[] }

export function useSaveSharedBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, members, ...row }: SharedBillInput) => {
      const saved = id
        ? await unwrap<{ id: string }>(db().from('shared_bills').update(row).eq('id', id).select('id').single())
        : await unwrap<{ id: string }>(db().from('shared_bills').insert(row).select('id').single())
      // One business per bill (Patrick 2026-12-15): drop any other, then add or update it.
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

/** Sets the month a bill begins (YYYY-MM-01). */
export function useSetBillBegins() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, month }: { id: string; month: string }) =>
      unwrap(db().from('shared_bills').update({ tracked_since: month }).eq('id', id).select('id').single()),
    onSuccess: () => invalidate(qc),
  })
}

export function usePaySharedBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { bill: string; date: string; amountMinor: Cents; account: string; ownerTreatment: string | null; period: string; entity?: string | null }) => {
      const paymentId = await unwrap<string>(db().rpc('pay_shared_bill', {
        p_bill: p.bill, p_date: p.date, p_amount_minor: p.amountMinor.toString(), p_account: p.account, p_owner_treatment: p.ownerTreatment, p_period: p.period,
        p_entity: p.entity ?? null,
      }))
      // The posted line, so the bill can be attached to it.
      const pay = await unwrap<{ source_transaction_id: string }>(db().from('shared_bill_payments').select('source_transaction_id').eq('id', paymentId).single())
      const lines = await paymentLines(pay.source_transaction_id)
      return { paymentId, lines }
    },
    onSuccess: () => invalidate(qc),
  })
}

/** Changes a logged bill: its entries are reversed and recorded again; the attached bill is kept. */
export function useUpdateSharedBillPayment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { payment: string; date: string; amountMinor: Cents; account: string; ownerTreatment: string | null; period: string; entity?: string | null }) => {
      const paymentId = await unwrap<string>(db().rpc('update_shared_bill_payment', {
        p_payment: p.payment, p_date: p.date, p_amount_minor: p.amountMinor.toString(), p_account: p.account,
        p_owner_treatment: p.ownerTreatment, p_period: p.period, p_entity: p.entity ?? null,
      }))
      const pay = await unwrap<{ source_transaction_id: string }>(db().from('shared_bill_payments').select('source_transaction_id').eq('id', paymentId).single())
      return { paymentId, lines: await paymentLines(pay.source_transaction_id) }
    },
    onSuccess: () => invalidate(qc),
  })
}

export type StoredReceipt = { document_id: string; title: string; file_name: string; document_date: string; likely: boolean }

/** Files already stored that aren't on any expense, the likeliest for this bill first. */
export const useStoredReceipts = (paymentId: string | undefined) =>
  useQuery({
    queryKey: ['documents', 'for_bill', paymentId],
    enabled: !!paymentId,
    queryFn: () => unwrap<StoredReceipt[]>(db().rpc('stored_receipts_for_bill', { p_payment: paymentId })),
  })

export function useStoredReceiptAsBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { payment: string; document: string }) => unwrap(db().rpc('use_stored_receipt', { p_payment: v.payment, p_document: v.document })),
    onSuccess: () => { invalidate(qc); void qc.invalidateQueries({ queryKey: ['documents'] }) },
  })
}

export function useVoidSharedBillPayment() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(db().rpc('void_shared_bill_payment', { p_payment: id })),
    onSuccess: () => invalidate(qc),
  })
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The CODB item a bill's text says it belongs to, when that isn't the item it is
 * being logged under: another active item whose vendor is named in the text (e.g.
 * a Columbia Gas bill uploaded under Water and sewer belongs under Heating).
 */
export function billBelongsElsewhere<B extends { id: string; vendor: string | null; status: string }>(text: string, current: B, bills: B[]): B | null {
  const t = squash(text)
  if (current.vendor && squash(current.vendor) && t.includes(squash(current.vendor))) return null
  return bills.find((b) => b.id !== current.id && b.status !== 'ended' && b.vendor && squash(b.vendor).length >= 4 && t.includes(squash(b.vendor))) ?? null
}

/** Months between two first-of-month dates (YYYY-MM-01), b minus a. */
const monthDiff = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7))

/**
 * Whether a bill is expected for a month (YYYY-MM-01). Monthly: every month.
 * Quarterly (Patrick 2026-12-12: water and sewer, billed every 3 months): every
 * third month, in step with the next due date (or, without one, the latest bill).
 * Other frequencies: never flagged.
 */
export function billExpectedIn(b: { billing_frequency: string; next_due_date: string | null }, month: string, latestPeriod?: string | null): boolean {
  if (b.billing_frequency === 'monthly') return true
  if (b.billing_frequency !== 'quarterly') return false
  const anchor = b.next_due_date ? `${b.next_due_date.slice(0, 7)}-01` : latestPeriod
  if (!anchor) return false
  return ((monthDiff(anchor, month) % 3) + 3) % 3 === 0
}

/** The latest month a bill was logged for, to keep a quarterly bill in step when it has no due date. */
export const latestPeriod = (b: Pick<SharedBill, 'id'>, payments: Pick<SharedBillPayment, 'bill_id' | 'period_month'>[]) =>
  payments.filter((p) => p.bill_id === b.id).map((p) => p.period_month).sort().pop() ?? null

/** Whether a month with no bill logged is flagged Missing: once it's over, from the month the bill begins, when one is expected. */
export const isMissing = (b: Pick<SharedBill, 'id' | 'status' | 'tracked_since' | 'billing_frequency' | 'next_due_date'>, month: string, thisMonth: string,
  payments: Pick<SharedBillPayment, 'bill_id' | 'period_month'>[]) =>
  b.status === 'active' && month < thisMonth && month >= b.tracked_since && billExpectedIn(b, month, latestPeriod(b, payments))

/** The month after a first-of-month date (YYYY-MM-01). */
export function monthAfter(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

/**
 * The month a new bill counts for (Patrick 2026-12-25): the month given, or for a
 * monthly bill whose month already has one, the month after if that one is free.
 * The database applies the same rule (private.open_bill_month).
 */
export function openMonth(b: { id: string; billing_frequency: string }, month: string,
  payments: Pick<SharedBillPayment, 'bill_id' | 'period_month' | 'payment_id'>[], except?: string): string {
  const taken = (m: string) => payments.some((p) => p.bill_id === b.id && p.period_month === m && p.payment_id !== except)
  if (b.billing_frequency !== 'monthly' || !taken(month)) return month
  const next = monthAfter(month)
  return taken(next) ? month : next
}

/** CODB sections by how often a bill comes (Patrick 2026-12-12). */
export const billingSections = [
  { key: 'monthly', title: 'Monthly billing', has: (f: string) => f === 'monthly' },
  { key: 'quarterly', title: 'Quarterly billing', has: (f: string) => f === 'quarterly' },
  { key: 'other', title: 'Other billing', has: (f: string) => f !== 'monthly' && f !== 'quarterly' },
] as const
