// Navigation. Everything about one business lives on that business's page
// (sub-tabs); the top level holds dashboards across all businesses.
export type NavItem = { label: string; path: string }

export const portfolioNav: NavItem[] = [
  { label: 'Dashboard', path: '/' },
  { label: 'Businesses', path: '/businesses' },
]

// Views that roll up every business.
export const acrossNav: NavItem[] = [
  { label: 'Tasks and Blockers', path: '/blockers' },
  { label: 'Financial Accounts', path: '/accounts' },
  { label: 'Expenses', path: '/expenses' },
  { label: 'Subscriptions', path: '/subscriptions' },
  { label: 'Reports', path: '/reports' },
  { label: 'CPA Export Center', path: '/cpa-export' },
]

// Sub-tabs on each business's page. Revenue and Integrations arrive in later phases.
export const businessNav: NavItem[] = [
  { label: 'Overview', path: '' },
  { label: 'Company', path: 'company' },
  { label: 'Registrations', path: 'registrations' },
  { label: 'Financial Accounts', path: 'accounts' },
  { label: 'Expenses', path: 'expenses' },
  { label: 'Subscriptions', path: 'subscriptions' },
  { label: 'Products', path: 'products' },
  { label: 'Tasks and Blockers', path: 'blockers' },
  { label: 'Documents', path: 'documents' },
  { label: 'Reports', path: 'reports' },
]
