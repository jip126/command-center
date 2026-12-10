import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'

export type AuthStage = 'loading' | 'signed_out' | 'needs_mfa_enrollment' | 'needs_mfa_verification' | 'ready'

type AuthState = { stage: AuthStage; session: Session | null; refresh: () => Promise<void>; signOut: () => Promise<void> }

const AuthContext = createContext<AuthState | null>(null)

const IDLE_LIMIT_MS = 30 * 60 * 1000

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [stage, setStage] = useState<AuthStage>('loading')

  const refresh = useCallback(async () => {
    if (!supabase) return
    const { data } = await supabase.auth.getSession()
    setSession(data.session)
    if (!data.session) return setStage('signed_out')
    const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel()
    if (aal.data?.currentLevel === 'aal2') return setStage('ready')
    // MFA is mandatory: either verify an existing factor or enroll one.
    setStage(aal.data?.nextLevel === 'aal2' ? 'needs_mfa_verification' : 'needs_mfa_enrollment')
  }, [])

  const signOut = useCallback(async () => {
    await supabase?.auth.signOut()
    setSession(null)
    setStage('signed_out')
  }, [])

  useEffect(() => {
    if (!supabase) return
    void refresh()
    const { data } = supabase.auth.onAuthStateChange(() => { void refresh() })
    return () => data.subscription.unsubscribe()
  }, [refresh])

  // Supabase Free has no server-side session timeout, so sign out after 30 idle minutes.
  useEffect(() => {
    if (stage === 'signed_out' || stage === 'loading') return
    let timer = window.setTimeout(() => void signOut(), IDLE_LIMIT_MS)
    const reset = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void signOut(), IDLE_LIMIT_MS)
    }
    const events = ['pointerdown', 'keydown', 'scroll', 'visibilitychange'] as const
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }))
    return () => {
      window.clearTimeout(timer)
      events.forEach((e) => window.removeEventListener(e, reset))
    }
  }, [stage, signOut])

  return <AuthContext.Provider value={{ stage, session, refresh, signOut }}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
