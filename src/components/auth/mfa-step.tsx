'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The second step of signing in: a code from the authenticator app, or a one-time recovery code. */
export function MfaStep({ ticket, onSuccess, onCancel }: { ticket: string; onSuccess: (accessToken: string) => void | Promise<void>; onCancel: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(useRecovery ? { action: 'mfa-recover', ticket, recoveryCode: value } : { action: 'mfa-verify', ticket, code: value }),
      })
      const json = await res.json().catch(() => ({})) as { data?: { session?: { access_token?: string } }; error?: string; message?: string }
      if (res.ok && json.data?.session?.access_token) { await onSuccess(json.data.session.access_token); return }
      setError(json.error || json.message || 'That did not work. Please try again.')
    } catch {
      setError('Could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="w-full max-w-sm space-y-4" data-testid="mfa-step">
      <div className="space-y-1 text-center">
        <h2 className="text-xl font-semibold">Two-factor sign-in</h2>
        <p className="text-sm text-slate-500">{useRecovery ? 'Enter one of your recovery codes. It works once and turns two-factor off.' : 'Enter the 6-digit code from your authenticator app.'}</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="mfa-input">{useRecovery ? 'Recovery code' : 'Code'}</Label>
        <Input
          id="mfa-input" data-testid="mfa-input" value={value} onChange={e => setValue(e.target.value)}
          autoComplete="one-time-code" autoFocus inputMode={useRecovery ? 'text' : 'numeric'} maxLength={useRecovery ? 20 : 7}
          placeholder={useRecovery ? 'xxxxx-xxxxx-xxxxx' : '123456'}
        />
      </div>
      {error && <p role="alert" data-testid="mfa-error" className="text-sm text-red-600">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy || value.trim().length < 6} data-testid="mfa-submit">{busy ? 'Checking...' : 'Continue'}</Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-emerald-700 underline" data-testid="mfa-toggle" onClick={() => { setUseRecovery(v => !v); setValue(''); setError(null) }}>{useRecovery ? 'Use the app instead' : 'Use a recovery code'}</button>
        <button type="button" className="text-slate-500 underline" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}
