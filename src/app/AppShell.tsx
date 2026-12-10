import { NavLink, Outlet, useParams } from 'react-router-dom'
import { businessNav, portfolioNav } from './nav'

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `block rounded-lg px-3 py-2 text-[0.95rem] transition-colors ${
    isActive ? 'bg-accent-soft font-medium text-accent' : 'text-ink hover:bg-stone-100'
  }`

export function AppShell() {
  const { businessId } = useParams()
  const items = businessId
    ? businessNav.map((i) => ({ ...i, path: `/b/${businessId}${i.path ? `/${i.path}` : ''}` }))
    : portfolioNav

  return (
    <div className="flex min-h-screen">
      <aside className="w-64 shrink-0 border-r border-line bg-card px-4 py-5">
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
          defaultValue=""
          disabled
          title="Businesses appear here once the backend is connected"
        >
          <option value="">All businesses</option>
        </select>
        <nav aria-label={businessId ? 'Business' : 'Portfolio'} className="space-y-0.5">
          {items.map((item) => (
            <NavLink key={item.path} to={item.path} end className={linkClass}>
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <main className="flex-1 px-10 py-8">
        <Outlet />
      </main>
    </div>
  )
}
