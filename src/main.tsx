import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import { AppShell } from './app/AppShell'
import { businessNav, portfolioNav } from './app/nav'
import { Dashboard } from './pages/Dashboard'
import { Placeholder } from './pages/Placeholder'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Dashboard />} />
          {portfolioNav.slice(1).map((i) => (
            <Route key={i.path} path={i.path} element={<Placeholder title={i.label} />} />
          ))}
        </Route>
        <Route path="/b/:businessId" element={<AppShell />}>
          {businessNav.map((i) =>
            i.path ? (
              <Route key={i.path} path={i.path} element={<Placeholder title={i.label} />} />
            ) : (
              <Route key="overview" index element={<Placeholder title="Overview" />} />
            ),
          )}
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
)
