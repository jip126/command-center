import type { ReactNode } from 'react'

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page px-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-card p-8 shadow-[0_1px_3px_rgba(0,0,0,0.04)]">
        <div className="mb-6 flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold">Command Center</span>
        </div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  )
}

export const inputClass =
  'w-full rounded-lg border border-line bg-page px-3 py-2 text-[0.95rem] outline-none focus:border-accent focus:bg-card'
export const buttonClass =
  'w-full rounded-lg bg-accent px-4 py-2 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50'

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? <p role="alert" className="mt-3 rounded-lg bg-problem-soft px-3 py-2 text-sm text-problem">{children}</p> : null
}
