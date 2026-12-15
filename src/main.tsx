import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import './index.css'
import { AppShell } from './app/AppShell'
import { ErrorBoundary } from './app/ErrorBoundary'
import { acrossNav, businessNav } from './app/nav'
import { AuthProvider } from './auth/AuthProvider'
import { Gate } from './auth/Gate'
import { Businesses } from './modules/entities/Businesses'
import { CompanyInfo } from './modules/entities/CompanyInfo'
import { Overview } from './modules/entities/Overview'
import { FinancialAccounts } from './modules/spending/FinancialAccounts'
import { CashFlow } from './modules/spending/CashFlow'
import { Subscriptions } from './modules/spending/Subscriptions'
import { Codb } from './modules/spending/SharedBills'
import { PattinHoldings } from './modules/spending/PattinHoldings'
import { AllExpenses } from './modules/spending/AllExpenses'
import { RentalPage, RentalsHome } from './modules/rentals/Rentals'
import { Documents } from './modules/documents/Documents'
import { Tasks } from './modules/tasks/Tasks'
import { CpaExport } from './modules/reports/CpaExport'
import { BusinessReportsRedirect, Reports } from './modules/reports/Reports'
import { Account } from './modules/settings/Account'
import { Backups } from './modules/settings/Settings'
import { Dashboard } from './pages/Dashboard'
import { Placeholder } from './pages/Placeholder'

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } })

const businessScreens: Record<string, React.ReactNode> = {
  company: <CompanyInfo />,
  accounts: <FinancialAccounts />,
  'cash-flow': <CashFlow />,
  subscriptions: <Subscriptions />,
  documents: <Documents />,
  blockers: <Tasks />,
}

const portfolioScreens: Record<string, React.ReactNode> = {
  '/subscriptions': <Subscriptions />,
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary page where="the app">
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Gate>
          <BrowserRouter>
            <Routes>
              <Route element={<AppShell />}>
                <Route index element={<Dashboard />} />
                <Route path="businesses" element={<Businesses />} />
                <Route path="settings" element={<Account />} />
                <Route path="backups" element={<Backups />} />
                <Route path="reports" element={<Reports />} />
                <Route path="cpa-export" element={<CpaExport />} />
                <Route path="accounts" element={<FinancialAccounts />} />
                <Route path="codb" element={<Codb />} />
                <Route path="pattin-holdings" element={<PattinHoldings />} />
                <Route path="shared-bills" element={<Navigate to="/codb" replace />} />
                <Route path="blockers" element={<Navigate to="/" replace />} />
                <Route path="expenses" element={<AllExpenses />} />
                <Route path="rentals" element={<RentalsHome />} />
                <Route path="rentals/:propertyId/:tab?" element={<RentalPage />} />
                <Route path="cash-flow" element={<Navigate to="/" replace />} />
                <Route path="subscriptions" element={<Navigate to="/" replace />} />
                {acrossNav.map((i) => (
                  <Route key={i.path} path={i.path} element={portfolioScreens[i.path] ?? <Placeholder title={i.label} />} />
                ))}
              </Route>
              <Route path="/b/:businessId" element={<AppShell />}>
                <Route index element={<Overview />} />
                {/* Older links (notifications) still point here. */}
                <Route path="registrations" element={<Navigate to="../company#filings" relative="path" replace />} />
                <Route path="reports" element={<BusinessReportsRedirect />} />
                <Route path="expenses" element={<Navigate to="../cash-flow" relative="path" replace />} />
                <Route path="products" element={<Navigate to="../subscriptions#products" relative="path" replace />} />
                {businessNav.filter((i) => i.path).map((i) => (
                  <Route key={i.path} path={i.path} element={businessScreens[i.path] ?? <Placeholder title={i.label} />} />
                ))}
              </Route>
            </Routes>
          </BrowserRouter>
        </Gate>
      </AuthProvider>
    </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
