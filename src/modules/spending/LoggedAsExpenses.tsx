import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { formatDate } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { db, unwrap } from '../../lib/supabase'
import { Button, ErrorNote } from '../../ui/kit'

type Match = { detail_id: string; bill_id: string; bill_name: string; period_month: string; paid_on: string; amount_minor: number | string
  label: string; has_receipt: boolean; month_has_bill: boolean; same_amount_payment: string | null; same_amount_has_bill: boolean }

const month = (m: string) => new Date(`${m}T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })

/**
 * Expenses already logged elsewhere that look like a CODB item's bill, so they can
 * be used instead of logging the bill again (Patrick 2026-12-25).
 */
export function LoggedAsExpenses() {
  const qc = useQueryClient()
  const [all, setAll] = useState(false)
  const matches = useQuery({ queryKey: ['shared_bill_payments', 'expense_matches'], queryFn: () => unwrap<Match[]>(db().rpc('codb_expense_matches')) })
  const use = useMutation({
    mutationFn: (m: Match) => unwrap<string>(db().rpc('use_expense_as_bill', {
      p_detail: m.detail_id, p_bill: m.bill_id, p_period: m.period_month, p_replace: m.same_amount_payment })),
    onSuccess: () => { for (const k of ['shared_bills', 'shared_bill_payments', 'shared_bill_history', 'transactions', 'expenses', 'documents']) void qc.invalidateQueries({ queryKey: [k] }) },
  })
  const list = matches.data ?? []
  if (!list.length) return null
  return (
    <div className="mb-4 rounded-2xl border border-line bg-white px-5 py-3 text-sm">
      <p className="font-medium">Already logged as expenses</p>
      <p className="text-muted">These look like bills for items below. Use one as the bill and its receipt moves with it, so you don't log it again.</p>
      <ul className="mt-2 divide-y divide-line">
        {(all ? list : list.slice(0, 6)).map((m) => (
          <li key={m.detail_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
            <div>
              <span className="font-medium">{m.bill_name}, {month(m.period_month)}</span>
              <span className="tabular ml-2">{formatMoney(BigInt(m.amount_minor))}</span>
              <div className="text-xs text-muted">
                {m.label}, paid {formatDate(m.paid_on)}, {m.has_receipt ? 'receipt attached' : 'no receipt'}.
                {m.same_amount_payment
                  ? ` The same amount is already logged around that date${m.same_amount_has_bill ? ', with its own copy attached' : ''}. Using this one replaces it.`
                  : m.month_has_bill ? ' This month already has another bill. Using this one adds to it.'
                    : m.period_month.slice(0, 7) !== m.paid_on.slice(0, 7) ? ` ${month(`${m.paid_on.slice(0, 7)}-01`)} already has its bill, so this one counts for the next month.` : ''}
              </div>
            </div>
            <Button variant="secondary" disabled={use.isPending} onClick={() => use.mutate(m)}>
              {m.same_amount_payment ? 'Replace with this' : 'Use as the bill'}
            </Button>
          </li>
        ))}
      </ul>
      {list.length > 6 && <button type="button" className="mt-1 text-muted underline" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
      <ErrorNote error={use.error} />
    </div>
  )
}
