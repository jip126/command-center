import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db } from '../../lib/supabase'
import type { CsvMapping, ImportRow } from './csv'

async function unwrap<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(error.message)
  return data as T
}

export type FinancialAccount = {
  id: string; entity_id: string | null; ownership: 'business' | 'personal'; institution: string | null; nickname: string
  account_type: string; mask: string | null; currency: string; ledger_account_id: string | null
  current_balance_minor: number | null; balance_as_of: string | null; connection_status: string
  csv_mapping: CsvMapping | null; is_active: boolean; notes: string | null
  credit_limit_minor: number | null; original_amount_minor: number | null; interest_rate_bps: number | null
  minimum_payment_minor: number | null; payment_due_day: number | null; maturity_date: string | null
  lender_contact: string | null; closed_on: string | null
}

export const debtTypes = ['credit_card', 'line_of_credit', 'loan']
export const isDebt = (t: string) => debtTypes.includes(t)
export type Txn = {
  id: string; financial_account_id: string; entity_id: string | null; source: string; transaction_date: string
  amount_minor: number; description: string; payee: string | null; status: string; review_status: string; kind: string | null
}
export type LedgerAccount = { id: string; entity_id: string; code: string; name: string; account_type: string; subtype: string }
export type ExpenseLine = {
  entity_id: string; entry_id: string; entry_date: string; account_id: string; account_code: string; account_name: string
  subtype: string; product_id: string | null; amount_minor: number; memo: string | null; vendor: string | null
  paid_by: string | null; owner_treatment: string | null; expense_detail_id: string | null
  source_transaction_id: string | null; counterparty_entity_id: string | null; receipt_document_id: string | null
  /** A voided line or its reversal: the pair cancels out and is hidden unless asked for. */
  is_voided?: boolean | null
}
export type Product = { id: string; entity_id: string; name: string; product_type: string; development_status: string }
export type Subscription = {
  id: string; entity_id: string; vendor: string; service: string | null; amount_minor: number; currency: string
  billing_frequency: string; next_renewal_date: string | null; paying_financial_account_id: string | null
  product_id: string | null; expense_account_id: string | null; status: string; notes: string | null
}

export const accountTypes = [
  ['checking', 'Checking'], ['savings', 'Savings'], ['credit_card', 'Credit card'], ['line_of_credit', 'Line of credit'], ['loan', 'Loan'],
  ['cash', 'Cash'], ['payment_processor', 'Payment processor'], ['other', 'Other'],
] as const

const invalidateSpending = (qc: ReturnType<typeof useQueryClient>) => {
  for (const k of ['transactions', 'expenses', 'financial_accounts', 'subscriptions', 'allocations', 'entities', 'entity', 'tasks']) {
    void qc.invalidateQueries({ queryKey: [k] })
  }
}

export const useFinancialAccounts = () =>
  useQuery({
    queryKey: ['financial_accounts'],
    queryFn: () => unwrap<FinancialAccount[]>(db().from('financial_accounts').select('*').order('nickname')),
  })

export function useSaveFinancialAccount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: Partial<FinancialAccount>) =>
      v.id
        ? unwrap(db().from('financial_accounts').update(v).eq('id', v.id))
        : unwrap(db().from('financial_accounts').insert(v)),
    onSuccess: () => invalidateSpending(qc),
  })
}

export const useAccountGaps = () =>
  useQuery({
    queryKey: ['financial_accounts', 'gaps'],
    queryFn: () => unwrap<{ id: string; entity_id: string | null; missing: string[] }[]>(db().from('financial_account_gaps').select('id, entity_id, missing')),
  })

export function useSetDebtStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { entity: string; status: 'unknown' | 'none' | 'has_debt' }) =>
      unwrap(db().from('legal_entities').update({ debt_status: v.status }).eq('id', v.entity)),
    onSuccess: () => {
      for (const k of ['entities', 'entity', 'tasks']) void qc.invalidateQueries({ queryKey: [k] })
    },
  })
}

export const useLedgerAccounts = () =>
  useQuery({
    queryKey: ['ledger_accounts'],
    queryFn: () => unwrap<LedgerAccount[]>(db().from('accounts').select('id, entity_id, code, name, account_type, subtype')
      .eq('is_active', true).order('code')),
  })

export const useProducts = () =>
  useQuery({
    queryKey: ['products'],
    queryFn: () => unwrap<Product[]>(db().from('products').select('id, entity_id, name, product_type, development_status').order('name')),
  })

export function useAddProduct() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { entity_id: string; name: string; product_type: string; development_status?: string; launch_date?: string | null }) =>
      unwrap(db().from('products').insert(v)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['products'] }),
  })
}

export const useTransactions = (filter: { review?: 'unreviewed'; accountId?: string } = {}) =>
  useQuery({
    queryKey: ['transactions', filter],
    queryFn: () => {
      let q = db().from('source_transactions').select('*').is('removed_at', null)
      if (filter.review) q = q.eq('review_status', filter.review)
      if (filter.accountId) q = q.eq('financial_account_id', filter.accountId)
      return unwrap<Txn[]>(q.order('transaction_date', { ascending: false }).limit(500))
    },
  })

export const useTransferCandidates = () =>
  useQuery({
    queryKey: ['transactions', 'transfer_candidates'],
    queryFn: () => unwrap<{ out_id: string; in_id: string; amount_minor: number }[]>(
      db().from('transfer_candidates').select('out_id, in_id, amount_minor')),
  })

export const useExpenses = (entityId?: string) =>
  useQuery({
    queryKey: ['expenses', entityId ?? 'all'],
    // Reads every page: the server returns at most 1,000 rows per request.
    queryFn: async () => {
      const out: ExpenseLine[] = []
      for (let from = 0; ; from += 1000) {
        let q = db().from('expense_register').select('*')
        if (entityId) q = q.eq('entity_id', entityId)
        const page = await unwrap<ExpenseLine[]>(q.order('entry_date', { ascending: false }).order('entry_id').order('account_id').range(from, from + 999))
        out.push(...page)
        if (page.length < 1000 || from >= 49000) return out
      }
    },
  })

export function useImport() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { accountId: string; rows: ImportRow[]; fileName: string; sha: string; mapping: CsvMapping }) =>
      unwrap<{ rows: number; imported: number; duplicates: number }>(db().rpc('import_transactions', {
        p_account: v.accountId, p_rows: v.rows, p_file_name: v.fileName, p_file_sha256: v.sha,
      })).then(async (r) => {
        await db().from('financial_accounts').update({ csv_mapping: v.mapping }).eq('id', v.accountId)
        return r
      }),
    onSuccess: () => invalidateSpending(qc),
  })
}

export type PostExpenseInput = {
  entity: string; expenseAccount: string; product?: string | null; vendor?: string | null
  ownerTreatment?: 'contribution' | 'due_to_owner' | null; notes?: string | null; recurring?: boolean
}

export function usePostExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: PostExpenseInput & { transaction: string }) =>
      unwrap(db().rpc('post_expense', {
        p_transaction: v.transaction, p_entity: v.entity, p_expense_account: v.expenseAccount, p_product: v.product ?? null,
        p_vendor: v.vendor ?? null, p_owner_treatment: v.ownerTreatment ?? null, p_notes: v.notes ?? null,
        p_is_recurring: v.recurring ?? false,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export function useManualExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: PostExpenseInput & { account: string; date: string; amountMinor: bigint; description: string }) =>
      unwrap(db().rpc('record_manual_expense', {
        p_account: v.account, p_date: v.date, p_amount_minor: v.amountMinor.toString(), p_description: v.description,
        p_entity: v.entity, p_expense_account: v.expenseAccount, p_product: v.product ?? null, p_vendor: v.vendor ?? null,
        p_owner_treatment: v.ownerTreatment ?? null, p_notes: v.notes ?? null, p_is_recurring: v.recurring ?? false,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export function useVoidExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (detailId: string) => unwrap(db().rpc('void_expense', { p_detail: detailId })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export function usePostTransfer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { out: string; in: string }) => unwrap(db().rpc('post_transfer', { p_out: v.out, p_in: v.in })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export function usePostOwnerEquity() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { transaction: string; kind: 'owner_contribution' | 'owner_distribution' }) =>
      unwrap(db().rpc('post_owner_equity', { p_transaction: v.transaction, p_kind: v.kind })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export function useMarkTransaction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { id: string; review_status: string; kind?: string | null }) =>
      unwrap(db().from('source_transactions').update({ review_status: v.review_status, kind: v.kind ?? null }).eq('id', v.id)),
    onSuccess: () => invalidateSpending(qc),
  })
}

export const useSubscriptions = (entityId?: string) =>
  useQuery({
    queryKey: ['subscriptions', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('subscriptions').select('*')
      if (entityId) q = q.eq('entity_id', entityId)
      return unwrap<Subscription[]>(q.order('next_renewal_date', { ascending: true, nullsFirst: false }))
    },
  })

export function useSaveSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: Partial<Subscription>) =>
      v.id ? unwrap(db().from('subscriptions').update(v).eq('id', v.id)) : unwrap(db().from('subscriptions').insert(v)),
    onSuccess: () => invalidateSpending(qc),
  })
}

export type AllocationLine = { entity_id: string; product_id: string | null; amount_minor: string; weight: string | null }

export const useAllocation = (key: { transaction?: string; subscription?: string }) =>
  useQuery({
    queryKey: ['allocations', key],
    enabled: !!(key.transaction || key.subscription),
    queryFn: async () => {
      let q = db().from('allocation_sets').select('id, method, total_minor, allocation_lines(entity_id, product_id, amount_minor, weight)')
      q = key.transaction ? q.eq('source_transaction_id', key.transaction) : q.eq('subscription_id', key.subscription!)
      const rows = await unwrap<{ id: string; method: string; total_minor: number; allocation_lines: AllocationLine[] }[]>(q)
      return rows[0] ?? null
    },
  })

/** Replaces the allocation for a transaction or subscription (one database transaction). */
export function useSaveAllocation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { transaction?: string; subscription?: string; method: string; total: bigint; lines: AllocationLine[] }) =>
      unwrap(db().rpc('save_allocation', {
        p_transaction: v.transaction ?? null, p_subscription: v.subscription ?? null, p_method: v.method,
        p_total_minor: v.total.toString(), p_lines: v.lines,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}

export type CashFlowItem = {
  entity_id: string; item_date: string; direction: 'in' | 'out'; status: 'counted' | 'unreviewed' | 'possible_duplicate'
  amount_minor: number; label: string; counterparty: string | null; source_transaction_id: string | null; account_name: string | null
}
export const useCashFlow = (from: string) =>
  useQuery({
    queryKey: ['transactions', 'cash_flow', from],
    queryFn: () => unwrap<CashFlowItem[]>(db().from('cash_flow_items').select('*').gte('item_date', from).order('item_date', { ascending: false })),
  })

// "Cash" and "My personal card" in Paid from: personal accounts made on first use, so
// expenses can be logged before any business account exists.
export const PAY_CASH = '__cash'
export const PAY_CARD = '__card'
const AUTO_NOTE = 'Added by Quick Expense'
// Accounts the app makes for itself and offers through other choices, so they're left out of
// "Paid from" lists: Cash / Personal card (offered as choices above), and the personal vehicle
// account that only holds mileage (a car is never a way to pay).
export const isAutoPersonal = (a: FinancialAccount) =>
  a.ownership === 'personal' && (a.notes === AUTO_NOTE || a.notes === 'Personal vehicle (mileage)')
export const isPersonalChoice = (v: string) => v === PAY_CASH || v === PAY_CARD
export const personalChoices = [[PAY_CASH, 'Cash'], [PAY_CARD, 'Personal card']] as const

/** The "Paid from" choice for a stored account: Cash / Personal card show as their own choices. */
export function payFromValue(accountId: string | null | undefined, accounts: FinancialAccount[]): string {
  if (!accountId) return ''
  const a = accounts.find((x) => x.id === accountId)
  if (a && a.ownership === 'personal' && a.notes === AUTO_NOTE) return a.account_type === 'cash' ? PAY_CASH : PAY_CARD
  return accountId
}

export async function resolvePayFrom(value: string, accounts: FinancialAccount[]): Promise<string> {
  if (!isPersonalChoice(value)) return value
  const type = value === PAY_CASH ? 'cash' : 'credit_card'
  const found = accounts.find((a) => isAutoPersonal(a) && a.is_active && a.account_type === type)
  if (found) return found.id
  // The cached list may be stale; check the database before adding one.
  const existing = await unwrap<{ id: string }[]>(db().from('financial_accounts').select('id')
    .eq('ownership', 'personal').eq('account_type', type).eq('notes', AUTO_NOTE).eq('is_active', true).limit(1))
  if (existing[0]) return existing[0].id
  const row = await unwrap<{ id: string }>(db().from('financial_accounts').insert({
    ownership: 'personal', entity_id: null, account_type: type, notes: AUTO_NOTE,
    nickname: value === PAY_CASH ? 'Cash' : 'Personal card', institution: value === PAY_CASH ? 'Cash' : 'Personal',
  }).select('id').single())
  return row.id
}

export type MileageRate = { year: number; rate_tenth_cents: number; source: string | null }
export type TripLeg = { from: string; to: string; miles_tenths: number }
export type TripDay = { date: string; legs: TripLeg[]; miles_tenths: number; rate_tenth_cents: number; amount_minor: number; expense_detail_id: string }
export type TripCostKind = 'flight' | 'lodging' | 'meal' | 'ground' | 'other'
export type TripPlace = { city: string; region: string; country: string }
export type TripCost = {
  kind: TripCostKind; date: string; amount_minor: number; vendor: string | null; description: string
  details: Record<string, string | boolean | undefined>; expense_detail_id: string; receipt_document_id: string | null; paid_from: string | null
}
export type TravelMode = 'drive' | 'fly' | 'other'
export type Trip = {
  id: string; entity_id: string; start_date: string; end_date: string; purpose: string; name: string | null
  travel_mode: TravelMode; locations: TripPlace[]
  met_with: string | null; discussed: string | null; status: 'posted' | 'voided'
  miles_tenths: number; amount_minor: number; days: TripDay[]; items: TripCost[]
}
export type TripInfo = {
  name: string; purpose: string; start: string; end: string; mode: TravelMode; locations: TripPlace[]; met_with: string; discussed: string
}
export type TripCostInput = {
  kind: TripCostKind; date: string; amount_minor: string; account: string; vendor: string | null; description: string
  details: Record<string, string | boolean>; category_code?: string
}
export const useMileageRates = () =>
  useQuery({ queryKey: ['mileage_rates'], queryFn: () => unwrap<MileageRate[]>(db().from('mileage_rates').select('year, rate_tenth_cents, source').order('year', { ascending: false })) })
export function useSaveMileageRate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { year: number; rate_tenth_cents: number }) => unwrap(db().from('mileage_rates').upsert({ ...v, source: 'Set in Settings' })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mileage_rates'] }),
  })
}
export const useTrips = (entityId: string) =>
  useQuery({ queryKey: ['expenses', 'trips', entityId], queryFn: () => unwrap<Trip[]>(db().from('trip_log').select('*').eq('entity_id', entityId).order('start_date', { ascending: false })) })
export function useSaveTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { trip: string | null; entity: string; info: TripInfo; days: { date: string; legs: TripLeg[] }[]; items: TripCostInput[]; ownerTreatment: string }) =>
      unwrap<{ trip: string; days: string[]; items: string[] }>(db().rpc('save_trip', {
        p_trip: v.trip, p_entity: v.entity, p_info: v.info, p_days: v.days, p_items: v.items, p_owner_treatment: v.ownerTreatment,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}
export function useRemoveTripCost() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (detail: string) => unwrap(db().rpc('remove_trip_cost', { p_detail: detail })),
    onSuccess: () => invalidateSpending(qc),
  })
}
export function useVoidTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { trip: string; reason: string }) => unwrap(db().rpc('void_trip', { p_trip: v.trip, p_reason: v.reason })),
    onSuccess: () => invalidateSpending(qc),
  })
}

/** "42.3" -> 423 tenths of a mile; null if not a valid distance. */
export function parseMiles(s: string): number | null {
  const m = s.trim().replace(/,/g, '').match(/^(\d{1,6})(?:\.(\d))?\d*$/)
  if (!m) return null
  const t = Number(m[1]) * 10 + Number(m[2] ?? 0)
  return t > 0 ? t : null
}
/** Same rounding as the database: miles (tenths) x rate (tenths of a cent), half up to cents. */
export const mileageAmount = (milesTenths: number, rateTenthCents: number) => (BigInt(milesTenths) * BigInt(rateTenthCents) + 50n) / 100n
export const rateLabel = (r: number) => `${Math.floor(r / 10)}${r % 10 ? `.${r % 10}` : ''} cents`

/** Revenue and expenses per business per month (YYYY-MM), for the Dashboard's profitability view. */
export type CashFlowMonth = { entity_id: string; month: string; in_minor: number; out_minor: number }
export const useCashFlowMonthly = () =>
  useQuery({
    queryKey: ['transactions', 'cash_flow_monthly'],
    queryFn: () => unwrap<CashFlowMonth[]>(db().from('cash_flow_monthly').select('*').order('month')),
  })

// ---------------------------------------------------------------------------
// Shared business card: purchases routed as shared (Pattin Holdings) or to one business.
// ---------------------------------------------------------------------------
export type CardPurchase = {
  id: string; financial_account_id: string; card_entity_id: string; source: string; transaction_date: string
  amount_minor: number; description: string; payee: string | null; review_status: string
  routed_to: 'shared' | 'business' | null; routed_at: string | null; card_nickname: string; card_mask: string | null
  suggested_code: string | null; possible_duplicate: boolean
}

export const useCardPurchases = () =>
  useQuery({
    queryKey: ['transactions', 'card_purchases'],
    queryFn: () => unwrap<CardPurchase[]>(db().from('card_purchases').select('*')
      .order('transaction_date', { ascending: false }).limit(1000)),
  })

export const isCardPurchase = (t: { amount_minor: number; financial_account_id: string; status: string }, accounts: FinancialAccount[]) =>
  t.amount_minor < 0 && t.status === 'posted' &&
  accounts.some((a) => a.id === t.financial_account_id && a.ownership === 'business' && a.account_type === 'credit_card')

export function useAddCardPurchase() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { account: string; date: string; amountMinor: bigint; description: string; payee?: string | null }) =>
      unwrap<string>(db().rpc('add_card_purchase', {
        p_account: v.account, p_date: v.date, p_amount_minor: v.amountMinor.toString(), p_description: v.description,
        p_payee: v.payee ?? null,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}

/** Routes a card purchase: target 'shared' (with `entities`, only those businesses) or one business id. */
export const routeCardPurchase = (v: { transaction: string; target: string; code: string; vendor?: string | null; entities?: string[] | null }) =>
  unwrap<string[]>(db().rpc('route_card_purchase', {
    p_transaction: v.transaction, p_target: v.target, p_code: v.code, p_vendor: v.vendor ?? null, p_entities: v.entities ?? null,
  }))

/** Expenses credited to a business before it was formed (Patrick 2026-12-12). */
export type EarlyExpense = {
  expense_detail_id: string; source_transaction_id: string; entity_id: string; legal_name: string; formation_date: string | null
  transaction_date: string; amount_minor: number; label: string; on_trip: boolean
}
export const useEarlyExpenses = () =>
  useQuery({
    queryKey: ['expenses', 'before_formation'],
    queryFn: () => unwrap<EarlyExpense[]>(db().from('expenses_before_formation').select('*').order('transaction_date')),
  })

/** Moves shared costs off businesses that didn't exist yet; returns what was fixed and what still needs a person. */
export function useRealignExpenses() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap<{ fixed: number; needs_review: number }>(db().rpc('realign_expenses')),
    onSuccess: () => { for (const k of ['expenses', 'transactions', 'financial_accounts', 'shared_expenses']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
}

export const markSharedExpense = (details: string[]) => unwrap(db().rpc('mark_shared_expense', { p_details: details }))

export type ExpenseDetail = {
  id: string; entity_id: string; expense_account_id: string; product_id: string | null; vendor: string | null
  owner_treatment: 'contribution' | 'due_to_owner' | null; notes: string | null; line_no: number; receipt_document_id: string | null
  source_transaction_id: string
  source_transactions: { source: string; transaction_date: string; amount_minor: number; financial_account_id: string; description: string }
}
/** One logged expense with its transaction, and how many lines share that transaction (a split). */
export const useExpenseDetail = (id: string | null) =>
  useQuery({
    queryKey: ['expenses', 'detail', id],
    enabled: !!id,
    queryFn: async () => {
      const d = await unwrap<ExpenseDetail>(db().from('expense_details')
        .select('id, entity_id, expense_account_id, product_id, vendor, owner_treatment, notes, line_no, receipt_document_id, source_transaction_id, source_transactions(source, transaction_date, amount_minor, financial_account_id, description)')
        .eq('id', id!).single())
      const lines = await unwrap<{ id: string; entity_id: string; expense_account_id: string; amount_minor: number | null }[]>(db().from('expense_details')
        .select('id, entity_id, expense_account_id, amount_minor').eq('source_transaction_id', d.source_transaction_id).eq('status', 'posted').order('line_no'))
      const mileage = await unwrap<{ id: string }[]>(db().from('trip_days').select('id').eq('expense_detail_id', d.id))
      const tripItem = await unwrap<{ id: string }[]>(db().from('trip_items').select('id').eq('expense_detail_id', d.id))
      return { ...d, lines, split: lines.length > 1, mileage: mileage.length > 0, onTrip: mileage.length + tripItem.length > 0 }
    },
  })
export function useEditExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { detail: string; entity: string; expenseAccount: string; product: string | null; vendor: string | null
      ownerTreatment: string | null; notes: string | null; date: string | null; amountMinor: bigint | null; account: string | null; description: string | null }) =>
      unwrap<string>(db().rpc('edit_expense', {
        p_detail: v.detail, p_entity: v.entity, p_expense_account: v.expenseAccount, p_product: v.product, p_vendor: v.vendor,
        p_owner_treatment: v.ownerTreatment, p_notes: v.notes, p_date: v.date, p_amount_minor: v.amountMinor?.toString() ?? null,
        p_account: v.account, p_description: v.description,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}
export function useReshareExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { detail: string; lines: { entity: string; expense_account: string; amount_minor: string; product: string | null }[]
      vendor: string | null; ownerTreatment: string | null; notes: string | null; date: string | null; amountMinor: bigint | null; account: string | null; description: string | null }) =>
      unwrap<string[]>(db().rpc('reshare_expense', {
        p_detail: v.detail, p_lines: v.lines, p_vendor: v.vendor, p_owner_treatment: v.ownerTreatment, p_notes: v.notes,
        p_date: v.date, p_amount_minor: v.amountMinor?.toString() ?? null, p_account: v.account, p_description: v.description,
      })),
    onSuccess: () => invalidateSpending(qc),
  })
}
