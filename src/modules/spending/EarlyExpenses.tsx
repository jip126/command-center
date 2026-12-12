import { formatDate } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { Button, ErrorNote } from '../../ui/kit'
import { useEarlyExpenses, useRealignExpenses } from './api'

/**
 * Expenses credited to a business before it was formed (Patrick 2026-12-12: only
 * businesses that existed on the expense date may take an expense). Shows only when
 * there are some, e.g. after a formation date is entered or corrected. Shared costs
 * can be fixed in one click; a cost that belonged to that business alone needs a
 * person to choose who it goes to.
 */
export function EarlyExpenses({ onEdit, entityId }: { onEdit: (detailId: string) => void; entityId?: string }) {
  const early = useEarlyExpenses()
  const realign = useRealignExpenses()
  const rows = (early.data ?? []).filter((r) => !entityId || r.entity_id === entityId)
  if (rows.length === 0 && !realign.data) return null
  return (
    <div className="mb-4 rounded-xl border border-attention/30 bg-attention-soft px-4 py-3 text-sm">
      {rows.length > 0 && <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-medium text-attention">
              {rows.length} expense{rows.length === 1 ? ' is' : 's are'} credited to a business before it was formed
            </p>
            <p className="mt-0.5 text-ink/80">
              Shared costs can move to the businesses that existed on the date. A cost that belonged to one business needs you to choose where it goes.
            </p>
          </div>
          <Button variant="secondary" disabled={realign.isPending} onClick={() => realign.mutate()}>
            {realign.isPending ? 'Fixing…' : 'Fix shared costs'}
          </Button>
        </div>
        <ul className="mt-3 divide-y divide-attention/20">
          {rows.map((r) => (
            <li key={r.expense_detail_id} className="flex flex-wrap items-center gap-3 py-1.5">
              <span className="w-28 whitespace-nowrap text-muted">{formatDate(r.transaction_date)}</span>
              <span className="flex-1">{r.label}</span>
              <span>{r.legal_name} <span className="text-muted">({r.formation_date ? `formed ${formatDate(r.formation_date)}` : 'not formed yet'})</span></span>
              <span className="tabular w-24 text-right">{formatMoney(BigInt(r.amount_minor))}</span>
              {r.on_trip
                ? <span className="w-24 text-right text-xs text-muted">Edit on its trip</span>
                : <button type="button" className="w-24 text-right text-accent" onClick={() => onEdit(r.expense_detail_id)}>Choose businesses</button>}
            </li>
          ))}
        </ul>
      </>}
      {realign.data && (
        <p className={rows.length ? 'mt-2 text-muted' : 'text-good'}>
          {realign.data.fixed === 0 ? 'No shared costs needed moving.' : `Moved ${realign.data.fixed} shared cost${realign.data.fixed === 1 ? '' : 's'} to the businesses that existed then.`}
          {realign.data.needs_review > 0 && ` ${realign.data.needs_review} still need${realign.data.needs_review === 1 ? 's' : ''} you to choose.`}
        </p>
      )}
      <ErrorNote error={early.error ?? realign.error} />
    </div>
  )
}
