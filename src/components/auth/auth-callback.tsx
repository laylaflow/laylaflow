'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MfaStep } from '@/components/auth/mfa-step'
import { describeAuthLinkError, parseAuthLinkHash } from '@/lib/auth-link-params'

/** Where a magic link or "Sign in with Google/GitHub" lands. Trades the link's tokens for a FlowPilot session. */
export function AuthCallback() {
  const [error, setError] = useState<string | null>(null)
  const [ticket, setTicket] = useState<string | null>(null)

  const started = useRef(false)

  useEffect(() => {
    // Read and trade the link once: the fragment is cleared on first read and a refresh token can only be used once.
    if (started.current) return
    started.current = true
    const link = parseAuthLinkHash(window.location.hash)
    // Remove the tokens from the address bar and history straight away.
    window.history.replaceState(null, '', window.location.pathname)
    if (link.errorCode) { const message = describeAuthLinkError(link.errorCode); queueMicrotask(() => setError(message)); return }
    if (!link.refreshToken) { queueMicrotask(() => setError('This sign-in link is not valid. Please sign in again.')); return }
    ;(async () => {
      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'exchange-session', refreshToken: link.refreshToken }),
        })
        const body = await res.json().catch(() => ({})) as { data?: { mfaRequired?: boolean; ticket?: string }; error?: string; message?: string }
        if (res.ok && body.data?.mfaRequired && body.data.ticket) { setTicket(body.data.ticket); return }
        if (res.ok) { window.location.replace('/app'); return }
        setError(body.error || body.message || 'Sign-in could not be completed. Please try again.')
      } catch {
        setError('Could not reach the server. Please try again.')
      }
    })()
  }, [])

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      {ticket ? (
        <MfaStep ticket={ticket} onCancel={() => window.location.replace('/app')} onSuccess={() => window.location.replace('/app')} />
      ) : error ? (
        <div role="alert" className="max-w-sm space-y-3 text-center" data-testid="auth-callback-error">
          <p className="text-sm">{error}</p>
          <a href="/app" className="text-sm font-medium text-emerald-600 underline">Back to sign in</a>
        </div>
      ) : (
        <div role="status" className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="size-4 animate-spin" />Signing you in...</div>
      )}
    </main>
  )
}
