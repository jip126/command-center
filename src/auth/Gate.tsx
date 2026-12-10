import type { ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from './AuthProvider'
import { MfaEnroll, MfaVerify } from './Mfa'
import { SignIn } from './SignIn'
import { AuthCard } from './ui'

/** Renders the app only for a signed-in session that has passed MFA (aal2). */
export function Gate({ children }: { children: ReactNode }) {
  const { stage } = useAuth()
  if (!supabase) {
    return (
      <AuthCard title="Not connected" subtitle="This build has no Supabase settings.">
        <p className="text-sm text-muted">Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then rebuild.</p>
      </AuthCard>
    )
  }
  switch (stage) {
    case 'loading': return <div className="p-10 text-muted">Loading…</div>
    case 'signed_out': return <SignIn />
    case 'needs_mfa_enrollment': return <MfaEnroll />
    case 'needs_mfa_verification': return <MfaVerify />
    case 'ready': return <>{children}</>
  }
}
