import { useEffect, useState, type FormEvent } from 'react'
import { db } from '../lib/supabase'
import { useAuth } from './AuthProvider'
import { AuthCard, buttonClass, ErrorText, inputClass } from './ui'

function CodeForm({ onSubmit, busy }: { onSubmit: (code: string) => void; busy: boolean }) {
  const [code, setCode] = useState('')
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(code.replace(/\s/g, '')) }
  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label htmlFor="code" className="mb-1 block text-sm font-medium">6-digit code</label>
        <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required
          className={`${inputClass} tabular tracking-[0.3em]`} value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
      <button type="submit" className={buttonClass} disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
    </form>
  )
}

export function MfaVerify() {
  const { refresh, signOut } = useAuth()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function verify(code: string) {
    setBusy(true)
    setError('')
    const factors = await db().auth.mfa.listFactors()
    const factor = factors.data?.totp.find((f) => f.status === 'verified')
    if (!factor) { setBusy(false); return setError('No verified authenticator found.') }
    const { error } = await db().auth.mfa.challengeAndVerify({ factorId: factor.id, code })
    setBusy(false)
    if (error) return setError('That code did not work. Try the current code from your authenticator app.')
    await refresh()
  }

  return (
    <AuthCard title="Two-factor check" subtitle="Enter the code from your authenticator app.">
      <CodeForm onSubmit={verify} busy={busy} />
      <ErrorText>{error}</ErrorText>
      <button className="mt-4 text-sm text-muted hover:text-ink" onClick={() => void signOut()}>Sign out</button>
    </AuthCard>
  )
}

export function MfaEnroll() {
  const { refresh, signOut } = useAuth()
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      // Clear abandoned, unverified enrollments before starting a new one.
      const existing = await db().auth.mfa.listFactors()
      for (const f of existing.data?.all ?? []) {
        if (f.status === 'unverified') await db().auth.mfa.unenroll({ factorId: f.id })
      }
      const { data, error } = await db().auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}`,
      })
      if (cancelled) return
      if (error || !data) return setError('Could not start two-factor setup. Reload to try again.')
      setFactor({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
    })()
    return () => { cancelled = true }
  }, [])

  async function verify(code: string) {
    if (!factor) return
    setBusy(true)
    setError('')
    const { error } = await db().auth.mfa.challengeAndVerify({ factorId: factor.id, code })
    setBusy(false)
    if (error) return setError('That code did not work. Check the time on your phone and try again.')
    await refresh()
  }

  return (
    <AuthCard title="Set up two-factor authentication"
      subtitle="Scan this with an authenticator app such as 1Password, Bitwarden, Google Authenticator or Authy.">
      {factor ? (
        <>
          <img src={factor.qr} alt="QR code for your authenticator app" className="mx-auto h-44 w-44" />
          <p className="mt-3 text-center text-xs text-muted">
            Or enter this key: <code className="break-all font-mono text-ink">{factor.secret}</code>
          </p>
          <div className="mt-5"><CodeForm onSubmit={verify} busy={busy} /></div>
          <p className="mt-4 text-xs text-muted">
            Tip: add a second device later in Settings, so losing your phone never locks you out.
          </p>
        </>
      ) : (
        !error && <p className="text-sm text-muted">Preparing…</p>
      )}
      <ErrorText>{error}</ErrorText>
      <button className="mt-4 text-sm text-muted hover:text-ink" onClick={() => void signOut()}>Sign out</button>
    </AuthCard>
  )
}
