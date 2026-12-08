'use client'

import { checkNewPassword } from '@/lib/password-policy'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { describeAuthLinkError, parseAuthLinkHash } from '@/lib/auth-link-params'

/** Where the "reset your password" email lands. */
export function ResetPassword() {
  const [token, setToken] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'saving' | 'done'>('idle')

  const read = useRef(false)

  useEffect(() => {
    if (read.current) return // the fragment is cleared on first read; React may run this effect twice in development
    read.current = true
    const link = parseAuthLinkHash(window.location.hash)
    window.history.replaceState(null, '', window.location.pathname)
    // The address fragment is browser-only, so it is read here and handed to state in a callback.
    queueMicrotask(() => {
      if (link.errorCode) setLinkError(describeAuthLinkError(link.errorCode))
      else if (!link.accessToken) setLinkError('This reset link is not valid. Please request a new one.')
      else setToken(link.accessToken)
    })
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const problem = checkNewPassword(password)
    if (problem) { setError(problem); return }
    if (password !== confirm) { setError('The two passwords do not match'); return }
    setState('saving')
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset-password', accessToken: token, newPassword: password }),
      })
      if (res.ok) { setState('done'); return }
      const body = await res.json().catch(() => ({})) as { error?: string; message?: string }
      setError(body.error || body.message || 'Password could not be updated. Please try again.')
    } catch {
      setError('Could not reach the server. Please try again.')
    }
    setState('idle')
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <h1 className="text-xl font-semibold">Choose a new password</h1>
      {linkError ? (
        <div role="alert" className="mt-4 space-y-3 text-sm" data-testid="reset-link-error">
          <p>{linkError}</p>
          <a href="/app" className="font-medium text-emerald-600 underline">Back to sign in</a>
        </div>
      ) : state === 'done' ? (
        <div role="status" className="mt-4 space-y-3 text-sm" data-testid="reset-done">
          <p>Your password has been updated. You have been signed out everywhere, so sign in with the new one.</p>
          <a href="/app" className="font-medium text-emerald-600 underline">Go to sign in</a>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
          <label className="block text-sm">New password
            <input type="password" autoComplete="new-password" className="mt-1 w-full rounded border px-3 py-2" value={password} onChange={e => setPassword(e.target.value)} />
          </label>
          <label className="block text-sm">Confirm new password
            <input type="password" autoComplete="new-password" className="mt-1 w-full rounded border px-3 py-2" value={confirm} onChange={e => setConfirm(e.target.value)} />
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <button type="submit" disabled={state === 'saving' || !token} className="w-full rounded bg-emerald-600 px-4 py-2 text-white disabled:opacity-60">{state === 'saving' ? 'Saving...' : 'Update password'}</button>
        </form>
      )}
    </main>
  )
}
