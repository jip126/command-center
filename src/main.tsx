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
import { Ownership } from './modules/entities/Ownership'
import { Registrations } from './modules/entities/Registrations'
import { Expenses } from './modules/spending/Expenses'
import { FinancialAccounts } from './modules/spending/FinancialAccounts'
import { Products } from './modules/spending/Products'
import { Subscriptions } from './modules/spending/Subscriptions'
import { Dashboard } from './pages/Dashboard'
import { Placeholder } from './pages/Placeholder'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })

const businessScreens: Record<string, React.ReactNode> = {
  company: <CompanyInfo />,
  registrations: <Registrations />,
  ownership: <Ownership />,
  accounts: <FinancialAccounts />,
  expenses: <Expenses />,
  subscriptions: <Subscriptions />,
  products: <Products />,
}

const portfolioScreens: Record<string, React.ReactNode> = {
  '/expenses': <Expenses />,
  '/accounts': <FinancialAccounts />,
  '/subscriptions': <Subscriptions />,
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
