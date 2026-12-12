import type { ReportTable } from '../../lib/table'
import {
  balanceSheet, expenseDetail, generalLedger, groupedSpending, ownerEquity, profitAndLoss, trialBalance,
  type Activity, type ExpenseRow, type LedgerLine, type Period,
} from './build'

export type ReportKey = 'pnl' | 'balance' | 'trial' | 'by_category' | 'by_vendor' | 'expenses' | 'ledger' | 'owner'

export const reportList: readonly (readonly [ReportKey, string])[] = [
  ['pnl', 'Profit and loss'], ['balance', 'Balance sheet'], ['trial', 'Trial balance'],
  ['by_category', 'Spending by category'], ['by_vendor', 'Spending by vendor'],
  ['expenses', 'Expense detail'], ['owner', 'Owner equity'], ['ledger', 'General ledger'],
]

export const needsLedger = (k: ReportKey) => k === 'ledger'
export const needsExpenses = (k: ReportKey) => ['by_category', 'by_vendor', 'expenses'].includes(k)

export type ReportData = {
  entity: string; period: Period; activity: Activity[]; ledger?: LedgerLine[]; expenses?: ExpenseRow[]
}

export function buildReport(k: ReportKey, d: ReportData): ReportTable {
  const { entity, period: p, activity } = d
  const ex = d.expenses ?? []
  switch (k) {
    case 'pnl': return profitAndLoss(entity, p, activity).table
    case 'balance': return balanceSheet(entity, p.to, activity).table
    case 'trial': return trialBalance(entity, p.to, activity)
    case 'by_category': return groupedSpending('Spending by category', entity, p, ex, (e) => e.account_name, 'Category')
    case 'by_vendor': return groupedSpending('Spending by vendor', entity, p, ex, (e) => e.vendor ?? e.memo ?? 'Unknown', 'Vendor')
    case 'expenses': return expenseDetail(entity, p, ex)
    case 'owner': return ownerEquity(entity, p, activity)
    case 'ledger': return generalLedger(entity, p, d.ledger ?? [])
  }
}
