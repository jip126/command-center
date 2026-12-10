import { useState, type FormEvent } from 'react'
import { db } from '../lib/supabase'
import { AuthCard, buttonClass, ErrorText, inputClass } from './ui'

export function SignIn() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const { error } = await db().auth.signInWithPassword({ email, password })
    setBusy(false)
    if (error) setError('Sign-in failed. Check your email and password.')
  }

  return (
    <AuthCard title="Sign in" subtitle="Private workspace. Two-factor authentication is required.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="email" className="mb-1 block text-sm font-medium">Email</label>
          <input id="email" type="email" autoComplete="username" required className={inputClass}
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-medium">Password</label>
          <input id="password" type="password" autoComplete="current-password" required className={inputClass}
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button type="submit" className={buttonClass} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <ErrorText>{error}</ErrorText>
    </AuthCard>
  )
}
