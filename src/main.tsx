import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './index.css'
import { AppShell } from './app/AppShell'
import { businessNav, portfolioNav } from './app/nav'
import { AuthProvider } from './auth/AuthProvider'
import { Gate } from './auth/Gate'
import { Businesses } from './modules/entities/Businesses'
import { CompanyInfo } from './modules/entities/CompanyInfo'
import { Overview } from './modules/entities/Overview'
import { Registrations } from './modules/entities/Registrations'
import { Expenses } from './modules/spending/Expenses'
import { FinancialAccounts } from './modules/spending/FinancialAccounts'
import { Products } from './modules/spending/Products'
import { Subscriptions } from './modules/spending/Subscriptions'
import { Documents } from './modules/documents/Documents'
import { Tasks } from './modules/tasks/Tasks'
import { CpaExport } from './modules/reports/CpaExport'
import { Reports } from './modules/reports/Reports'
import { Dashboard } from './pages/Dashboard'
import { Placeholder } from './pages/Placeholder'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })

const businessScreens: Record<string, React.ReactNode> = {
  company: <CompanyInfo />,
  registrations: <Registrations />,
  accounts: <FinancialAccounts />,
  expenses: <Expenses />,
  subscriptions: <Subscriptions />,
  products: <Products />,
  documents: <Documents />,
  blockers: <Tasks />,
  reports: <Reports />,
}

const portfolioScreens: Record<string, React.ReactNode> = {
  '/expenses': <Expenses />,
  '/accounts': <FinancialAccounts />,
  '/subscriptions': <Subscriptions />,
  '/blockers': <Tasks />,
  '/documents': <Documents />,
  '/reports': <Reports />,
  '/cpa-export': <CpaExport />,
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Gate>
          <BrowserRouter>
            <Routes>
              <Route element={<AppShell />}>
                <Route index element={<Dashboard />} />
                <Route path="businesses" element={<Businesses />} />
                {portfolioNav.slice(2).map((i) => (
                  <Route key={i.path} path={i.path} element={portfolioScreens[i.path] ?? <Placeholder title={i.label} />} />
                ))}
              </Route>
              <Route path="/b/:businessId" element={<AppShell />}>
                <Route index element={<Overview />} />
                {businessNav.filter((i) => i.path).map((i) => (
                  <Route key={i.path} path={i.path} element={businessScreens[i.path] ?? <Placeholder title={i.label} />} />
                ))}
              </Route>
            </Routes>
          </BrowserRouter>
        </Gate>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
)
