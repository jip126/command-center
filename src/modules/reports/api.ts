import { useQuery } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'
import type { ExpenseRow, LedgerLine } from './build'
import { toActivity } from './build'

export type ActivityRow = Parameters<typeof toActivity>[0][number]

export const fetchActivity = async (entity: string, from: string, to: string) =>
  toActivity(await unwrap<ActivityRow[]>(db().rpc('account_activity', { p_entity: entity, p_from: from, p_to: to })))

export const useActivity = (entity: string | undefined, from: string, to: string) =>
  useQuery({
    queryKey: ['activity', entity, from, to],
    enabled: !!entity,
    queryFn: () => fetchActivity(entity!, from, to),
  })

export const fetchLedger = (entity: string, from: string, to: string) =>
  unwrap<LedgerLine[]>(db().from('ledger_lines')
    .select('entry_date, account_code, account_name, entry_memo, memo, source_type, debit_minor, credit_minor, entry_id')
    .eq('entity_id', entity).eq('is_voided', false).gte('entry_date', from).lte('entry_date', to).order('entry_date').limit(20000))

export const fetchExpenses = (entity: string, from: string, to: string) =>
  unwrap<ExpenseRow[]>(db().from('expense_register')
    .select('entry_date, vendor, memo, account_name, product_id, paid_by, owner_treatment, tax_label, amount_minor')
    // Changed or removed entries and their reversals cancel out; reports show only what is current.
    .eq('entity_id', entity).eq('is_voided', false).gte('entry_date', from).lte('entry_date', to).order('entry_date').limit(20000))

export const useLedger = (entity: string | undefined, from: string, to: string, enabled: boolean) =>
  useQuery({ queryKey: ['ledger', entity, from, to], enabled: !!entity && enabled, queryFn: () => fetchLedger(entity!, from, to) })

export const useExpenseRows = (entity: string | undefined, from: string, to: string, enabled: boolean) =>
  useQuery({ queryKey: ['expense_rows', entity, from, to], enabled: !!entity && enabled, queryFn: () => fetchExpenses(entity!, from, to) })

export type ExportLog = { id: string; entity_ids: string[]; rental_property_ids?: string[]; period_from: string; period_to: string; formats: string[]
  included_ein: boolean; included_documents: boolean; file_name: string; created_at: string }

export const useExportLog = () =>
  useQuery({
    queryKey: ['cpa_exports'],
    queryFn: () => unwrap<ExportLog[]>(db().from('cpa_exports').select('*').order('created_at', { ascending: false }).limit(20)),
  })
