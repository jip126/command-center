import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = {
  children: ReactNode
  /** Where the problem happened, shown to the user ("this screen", "this form"). */
  where?: string
  /** Called by "Close" when the boundary wraps a pop-up. */
  onClose?: () => void
  /** Whole-page fallback (used outside the app shell). */
  page?: boolean
}
type State = { error: Error | null; copied: boolean }

/** The error text to show and copy: message, then the first lines of the stack. */
export function errorDetails(error: unknown, componentStack?: string | null) {
  const e = error instanceof Error ? error : new Error(typeof error === 'string' ? error : JSON.stringify(error))
  const stack = (e.stack ?? '').split('\n').slice(0, 6).join('\n')
  const parts = [`${e.name}: ${e.message}`, stack, componentStack ? `Component:${componentStack.split('\n').slice(0, 6).join('\n')}` : '']
  return [...new Set(parts.filter(Boolean))].join('\n')
}

/**
 * Catches a crash while drawing part of the app, so one broken screen or pop-up
 * shows what went wrong (and can be closed) instead of turning the whole page white.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: false }
  private details = ''

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.details = errorDetails(error, info.componentStack)
    console.error('Command Center crashed:', this.details)
  }

  private reset = () => this.setState({ error: null, copied: false })

  render() {
    const { error, copied } = this.state
    if (!error) return this.props.children
    const { where = 'this screen', onClose, page } = this.props
    const body = (
      <div role="alert" className="rounded-2xl border border-problem/30 bg-card p-6 shadow-sm">
        <h2 className="text-base font-semibold text-problem">Something went wrong on {where}</h2>
        <p className="mt-2 text-sm text-muted">
          Nothing you already saved was lost. {onClose ? 'Close this and try again' : 'Try again, or reload the page'}. If it keeps happening,
          copy the details below and send them over so it can be fixed.
        </p>
        <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-page p-3 text-xs text-ink">{error.message || String(error)}</pre>
        <div className="mt-4 flex flex-wrap gap-2">
          {onClose
            ? <button type="button" className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90" onClick={() => { this.reset(); onClose() }}>Close</button>
            : <button type="button" className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90" onClick={this.reset}>Try again</button>}
          <button type="button" className="rounded-lg border border-line px-4 py-2 text-sm font-medium hover:bg-stone-50" onClick={() => location.reload()}>Reload page</button>
          <button type="button" className="rounded-lg px-4 py-2 text-sm text-muted hover:text-ink"
            onClick={() => void navigator.clipboard?.writeText(this.details || errorDetails(error)).then(() => this.setState({ copied: true }))}>
            {copied ? 'Copied' : 'Copy details'}
          </button>
        </div>
      </div>
    )
    if (onClose) {
      return (
        <div className="fixed inset-0 z-40 flex items-start justify-center bg-stone-900/20 px-4 py-10">
          <div className="w-full max-w-lg">{body}</div>
        </div>
      )
    }
    return page ? <div className="mx-auto max-w-lg p-10">{body}</div> : body
  }
}
