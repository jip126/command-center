import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useEntities } from '../modules/entities/api'
import { NotificationBell } from '../modules/notifications/Bell'
import { QuickExpense } from '../modules/spending/QuickExpense'
import { useCardPurchases } from '../modules/spending/api'
import { useRentalProperties } from '../modules/rentals/api'
import { Badge, Button } from '../ui/kit'
import { stageLabel } from '../modules/entities/types'
import { ErrorBoundary } from './ErrorBoundary'
import { GearMenu } from './GearMenu'
import { UpdateBanner } from './UpdateBanner'
import { acrossNav, businessNav, portfolioNav } from './nav'

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `block rounded-lg px-3 py-2 text-[0.95rem] transition-colors ${
    isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-stone-100'
  }`

export function AppShell() {
  const { businessId } = useParams()
  const { signOut, session } = useAuth()
  const entities = useEntities()
  const current = entities.data?.find((e) => e.id === businessId)
  const [quick, setQuick] = useState(false)
  // A crash on one screen shows an error card there (sidebar still works) and clears on moving to another screen.
  const { pathname } = useLocation()
  const screen = <ErrorBoundary key={pathname}><Outlet /></ErrorBoundary>
  const cardPurchases = useCardPurchases()
  const rentals = useRentalProperties()
  const toAssign = (cardPurchases.data ?? []).filter((p) => p.review_status === 'unreviewed').length

  // "N" opens quick expense from anywhere, unless the user is typing or a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' && e.key !== 'N') return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
      if (document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      setQuick(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-line bg-card px-4 py-5">
        <div className="mb-6 flex shrink-0 items-center gap-2 px-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="text-[1.05rem] font-semibold">Command Center</span>
        </div>
        <nav aria-label="Main" className="-mx-1 min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1">
          {portfolioNav.map((item) => (
            <NavLink key={item.path} to={item.path} end className={linkClass}>{item.label}</NavLink>
          ))}
          <div className="ml-3 space-y-0.5 border-l border-line pl-2">
            {(entities.data ?? []).map((e) => (
              <NavLink key={e.id} to={`/b/${e.id}`}
                className={({ isActive }) => `block truncate rounded-lg px-3 py-1.5 text-sm transition-colors ${
                  isActive || e.id === businessId ? 'bg-accent-soft font-medium text-accent' : 'text-muted hover:bg-stone-100 hover:text-ink'}`}>
                {e.legal_name}
              </NavLink>
            ))}
            <Link to="/businesses?new=1" className="block rounded-lg px-3 py-1.5 text-sm text-accent hover:bg-stone-100">+ Add business</Link>
          </div>
          <NavLink to="/expenses" className={linkClass} title="Every logged expense, by business and shared">Expenses</NavLink>
          <NavLink to="/pattin-holdings" className={linkClass} title="Shared costs and business card purchases to assign">
            <span className="flex items-center justify-between gap-2">Pattin Holdings
              {toAssign > 0 && <Badge tone="attention">{toAssign}</Badge>}</span>
          </NavLink>
          <NavLink to="/codb" className={linkClass} title="Cost of doing business: shared monthly bills">CODB</NavLink>
          {/* Personal rental property: kept apart from the businesses (Patrick 2026-12-13). */}
          <div className="mt-4 border-t border-line pt-4">
            <NavLink to="/rentals" className={linkClass} title="Personally owned rental property, reported on Schedule E">
              {(rentals.data ?? []).length > 1 ? 'Rental properties' : 'Rental property'}</NavLink>
          </div>
          {acrossNav.length > 0 && <p className="px-3 pb-1 pt-5 text-xs font-medium uppercase tracking-wide text-muted">Across all businesses</p>}
          {acrossNav.map((item) => (
            <NavLink key={item.path} to={item.path} end className={linkClass}>{item.label}</NavLink>
          ))}
        </nav>
        <div className="shrink-0 pt-4">
          <Button className="w-full justify-center" onClick={() => setQuick(true)}>Quick Expense <span className="ml-1 opacity-70">N</span></Button>
        </div>
        <div className="mt-4 shrink-0 border-t border-line px-2 pt-4 text-sm">
          <p className="truncate text-muted" title={session?.user.email}>{session?.user.email}</p>
          <button className="mt-1 text-muted hover:text-ink" onClick={() => void signOut()}>Sign out</button>
        </div>
      </aside>
      <main className="relative flex-1 px-10 py-8">
        <div className="absolute right-8 top-6 flex items-center gap-1"><NotificationBell /><GearMenu /></div>
        <UpdateBanner />
        {businessId ? (
          <div className="mx-auto max-w-6xl">
            <div className="mb-1 flex items-center gap-3 pr-24">
              <h1 className="text-2xl font-semibold">{current?.legal_name ?? ''}</h1>
              {current && <Badge tone="accent">{stageLabel(current.stage)}</Badge>}
            </div>
            <nav aria-label="Business sections" className="-mx-1 mb-8 flex gap-1 overflow-x-auto border-b border-line">
              {businessNav.map((i) => (
                <NavLink key={i.path} to={`/b/${businessId}${i.path ? `/${i.path}` : ''}`} end
                  className={({ isActive }) => `whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${
                    isActive ? 'border-accent font-medium text-accent' : 'border-transparent text-muted hover:text-ink'}`}>
                  {i.label}
                </NavLink>
              ))}
            </nav>
            {screen}
          </div>
        ) : screen}
      </main>
      {quick && (
        <ErrorBoundary where="the expense form" onClose={() => setQuick(false)}>
          <QuickExpense defaultEntity={businessId} onClose={() => setQuick(false)} />
        </ErrorBoundary>
      )}
    </div>
  )
}
