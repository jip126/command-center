// Navigation from the specification, kept two levels deep.
export type NavItem = { label: string; path: string }

export const portfolioNav: NavItem[] = [
  { label: 'Dashboard', path: '/' },
  { label: 'Businesses', path: '/businesses' },
  { label: 'Expenses', path: '/expenses' },
  { label: 'Financial Accounts', path: '/accounts' },
  { label: 'Subscriptions', path: '/subscriptions' },
  { label: 'Documents', path: '/documents' },
  { label: 'Tasks and Blockers', path: '/blockers' },
  { label: 'Reports', path: '/reports' },
  { label: 'CPA Export Center', path: '/cpa-export' },
  { label: 'Settings', path: '/settings' },
]

export const businessNav: NavItem[] = [
  { label: 'Overview', path: '' },
  { label: 'Company Information', path: 'company' },
  { label: 'Registrations', path: 'registrations' },
  { label: 'Documents', path: 'documents' },
  { label: 'Financial Accounts', path: 'accounts' },
  { label: 'Expenses', path: 'expenses' },
  { label: 'Revenue', path: 'revenue' },
  { label: 'Products and Projects', path: 'products' },
  { label: 'Subscriptions', path: 'subscriptions' },
  { label: 'Reports', path: 'reports' },
  { label: 'Tasks and Blockers', path: 'blockers' },
  { label: 'Integrations', path: 'integrations' },
  { label: 'Settings', path: 'settings' },
]
