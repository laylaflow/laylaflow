'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ShieldCheck } from 'lucide-react'
import { api, ApiClientError, setTokens } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

type Status = { enabled: boolean; recoveryCodesRemaining: number }
type Setup = { factorId: string; secret: string; qrCode: string }
type Pending = null | 'disable' | 'new-recovery-codes'

const message = (err: unknown, fallback: string) => (err instanceof ApiClientError ? err.message : fallback)

/** Turn two-factor sign-in (authenticator app) on or off, and manage recovery codes. */
export function TwoFactorCard() {
  const [status, setStatus] = useState<Status | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await api.get<Status>('/api/v1/profile/mfa')
      if (res.success) setStatus(res.data as Status)
    } catch { /* the card simply stays hidden if the status cannot be read */ }
  }, [])
  useEffect(() => { void load() }, [load])

  async function run<T>(body: Record<string, unknown>, fallback: string): Promise<T | null> {
    setBusy(true)
    try {
      const res = await api.post<T>('/api/v1/profile/mfa', body)
      return res.success ? (res.data as T) : null
    } catch (err) {
      toast.error(message(err, fallback))
      return null
    } finally {
      setBusy(false)
    }
  }

  async function start() {
    const data = await run<Setup>({ action: 'enroll' }, 'Could not start setup')
    if (data) { setSetup(data); setCode('') }
  }

  async function confirm() {
    if (!setup) return
    const data = await run<{ recoveryCodes: string[]; session?: { access_token?: string } }>({ action: 'confirm', factorId: setup.factorId, code }, 'That code is not right')
    if (!data) return
    // Supabase upgrades this session to the second level; keep using the upgraded one.
    if (data.session?.access_token) setTokens(data.session.access_token)
    setSetup(null); setCode(''); setCodes(data.recoveryCodes)
    void load()
  }

  async function confirmPending() {
    if (!pending) return
    if (pending === 'disable') {
      const data = await run<{ enabled: boolean }>({ action: 'disable', code }, 'That code is not right')
      if (data) { toast.success('Two-factor sign-in is off'); setPending(null); setCode(''); void load() }
    } else {
      const data = await run<{ recoveryCodes: string[] }>({ action: 'new-recovery-codes', code }, 'That code is not right')
      if (data) { setCodes(data.recoveryCodes); setPending(null); setCode(''); void load() }
    }
  }

  if (!status) return null

  return (
    <Card data-testid="two-factor-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><ShieldCheck className="size-5" />Two-factor sign-in</CardTitle>
        <CardDescription>Ask for a code from an authenticator app (Google Authenticator, 1Password, Authy) as well as your password.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {codes ? (
          <div className="space-y-3" data-testid="recovery-codes">
            <p className="text-sm font-medium">Save these recovery codes now. They are shown once.</p>
            <p className="text-sm text-slate-600">Each one works once if you lose your phone. Using one turns two-factor off so you can set it up again.</p>
            <pre className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-3 font-mono text-sm">{codes.map(c => <span key={c}>{c}</span>)}</pre>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => { void navigator.clipboard?.writeText(codes.join('\n')); toast.success('Copied') }}>Copy</Button>
              <Button onClick={() => setCodes(null)} data-testid="codes-saved">I have saved them</Button>
            </div>
          </div>
        ) : setup ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">Scan this with your authenticator app, then enter the 6-digit code it shows.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qrCode} alt="Authenticator app QR code" className="size-44 rounded-md border bg-white p-2" />
            <p className="text-xs text-slate-500">Cannot scan? Enter this key instead: <code className="select-all font-mono">{setup.secret}</code></p>
            <div className="space-y-1">
              <Label htmlFor="setup-code">Code</Label>
              <Input id="setup-code" data-testid="setup-code" value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" maxLength={7} autoComplete="one-time-code" placeholder="123456" />
            </div>
            <div className="flex gap-2">
              <Button disabled={busy || code.replace(/\s/g, '').length !== 6} onClick={confirm} data-testid="setup-confirm">Turn on</Button>
              <Button variant="outline" onClick={() => setSetup(null)}>Cancel</Button>
            </div>
          </div>
        ) : pending ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{pending === 'disable' ? 'Enter a code from your authenticator app to turn two-factor off.' : 'Enter a code from your authenticator app to replace your recovery codes.'}</p>
            <Input data-testid="pending-code" value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" maxLength={7} autoComplete="one-time-code" placeholder="123456" />
            <div className="flex gap-2">
              <Button disabled={busy || code.replace(/\s/g, '').length !== 6} onClick={confirmPending} data-testid="pending-confirm">Confirm</Button>
              <Button variant="outline" onClick={() => { setPending(null); setCode('') }}>Cancel</Button>
            </div>
          </div>
        ) : status.enabled ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600" data-testid="mfa-on">Two-factor sign-in is on. {status.recoveryCodesRemaining} recovery codes left.</p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => { setPending('new-recovery-codes'); setCode('') }}>New recovery codes</Button>
              <Button variant="outline" className="border-red-200 text-red-700 hover:bg-red-50" onClick={() => { setPending('disable'); setCode('') }} data-testid="mfa-disable">Turn off</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600">Two-factor sign-in is off.</p>
            <Button onClick={start} disabled={busy} data-testid="mfa-enable">Turn on</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
