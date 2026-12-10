import { useEffect, useState } from 'react'
import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useEntities } from '../modules/entities/api'
import { NotificationBell } from '../modules/notifications/Bell'
import { QuickExpense } from '../modules/spending/QuickExpense'
import { businessNav, portfolioNav } from './nav'

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `block rounded-lg px-3 py-2 text-[0.95rem] transition-colors ${
    isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-stone-100'
  }`

export function AppShell() {
  const { businessId } = useParams()
  const navigate = useNavigate()
  const { signOut, session } = useAuth()
  const entities = useEntities()
  const items = businessId
    ? businessNav.map((i) => ({ ...i, path: `/b/${businessId}${i.path ? `/${i.path}` : ''}` }))
    : portfolioNav
  const [quick, setQuick] = useState(false)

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
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-card px-4 py-5">
        <div className="mb-6 flex items-center gap-2 px-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="text-[1.05rem] font-semibold">Command Center</span>
        </div>
        <label className="mb-1 block px-2 text-xs font-medium uppercase tracking-wide text-muted" htmlFor="switcher">
          Viewing
        </label>
        <select
          id="switcher"
          className="mb-5 w-full rounded-lg border border-line bg-page px-3 py-2 text-sm"
          value={businessId ?? ''}
          onChange={(e) => navigate(e.target.value ? `/b/${e.target.value}` : '/')}
        >
          <option value="">All businesses</option>
          {(entities.data ?? []).map((e) => (
            <option key={e.id} value={e.id}>{e.legal_name}</option>
          ))}
        </select>
        <nav aria-label={businessId ? 'Business' : 'Portfolio'} className="space-y-0.5">
          {items.map((item) => (
            <NavLink key={item.path} to={item.path} end className={linkClass}>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto border-t border-line px-2 pt-4 text-sm">
          <p className="truncate text-muted" title={session?.user.email}>{session?.user.email}</p>
          <button className="mt-1 text-muted hover:text-ink" onClick={() => void signOut()}>Sign out</button>
        </div>
      </aside>
      <main className="relative flex-1 px-10 py-8">
        <div className="absolute right-8 top-6"><NotificationBell /></div>
        <Outlet />
      </main>
      {quick && <QuickExpense defaultEntity={businessId} onClose={() => setQuick(false)} />}
    </div>
  )
}
