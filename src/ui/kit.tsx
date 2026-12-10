import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex items-start justify-between gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
    </div>
  )
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}

type Variant = 'primary' | 'secondary' | 'quiet'
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-white hover:opacity-90',
  secondary: 'border border-line bg-card text-ink hover:bg-stone-50',
  quiet: 'text-muted hover:text-ink',
}
export function Button({ variant = 'primary', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type="button" {...p}
    className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:opacity-50 ${variants[variant]} ${className}`} />
}

const control = 'w-full rounded-lg border border-line bg-page px-3 py-2 text-[0.95rem] outline-none focus:border-accent focus:bg-card'

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  )
}
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={`${control} ${p.className ?? ''}`} />
export const TextArea = (p: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea rows={3} {...p} className={`${control} ${p.className ?? ''}`} />
export function Select({ options, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { options: readonly (readonly [string, string])[] }) {
  return (
    <select {...p} className={`${control} ${p.className ?? ''}`}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
}

type Tone = 'neutral' | 'good' | 'attention' | 'problem' | 'accent'
const tones: Record<Tone, string> = {
  neutral: 'bg-stone-100 text-muted',
  good: 'bg-good-soft text-good',
  attention: 'bg-attention-soft text-attention',
  problem: 'bg-problem-soft text-problem',
  accent: 'bg-accent-soft text-accent',
}
export const Badge = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) =>
  <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>

export function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line text-muted">
            {head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
      {empty && <p className="px-3 py-8 text-center text-sm text-muted">{empty}</p>}
    </div>
  )
}
export const Td = ({ children, className = '' }: { children?: ReactNode; className?: string }) =>
  <td className={`px-3 py-2.5 align-top ${className}`}>{children}</td>

export function Dialog({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  if (!open) return null
  // The dialog never grows past the window: its header stays put and its body scrolls,
  // so long forms (like a multi-day trip) can always reach their buttons.
  return (
    <div className="fixed inset-0 z-20 flex items-start justify-center bg-stone-900/20 px-4 py-6 sm:py-10"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className={`flex max-h-full w-full flex-col ${wide ? 'max-w-3xl' : 'max-w-lg'} rounded-2xl border border-line bg-card shadow-lg`}>
        <div className="flex shrink-0 items-center justify-between px-6 pt-6 pb-5">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-muted hover:text-ink">✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><div className="px-6 pb-6">{children}</div></div>
      </div>
    </div>
  )
}

/** A dialog's action buttons, pinned to the bottom of the dialog while its body scrolls. */
export const DialogFooter = ({ children }: { children: ReactNode }) => (
  <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex justify-end gap-2 border-t border-line bg-card px-6 py-4">{children}</div>
)

export const ErrorNote = ({ error }: { error: unknown }) =>
  error ? <p role="alert" className="mt-3 rounded-lg bg-problem-soft px-3 py-2 text-sm text-problem">{(error as Error).message}</p> : null
