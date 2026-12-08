'use client'

// The office's WhatsApp number: where Meta should send messages, the verify token to paste, the app secret that proves
// messages come from Meta, and the phone number ID. Owners and admins only: for anyone else the card stays out of the way.

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

interface ChannelView { code: string; verifyToken: string; enabled: boolean; phoneNumberId: string | null; hasSecret: boolean }

export function WhatsappChannelCard() {
  const [channel, setChannel] = useState<ChannelView | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [phone, setPhone] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function apply(next: ChannelView | null) {
    setChannel(next); setSecret('')
    if (next) { setEnabled(next.enabled); setPhone(next.phoneNumberId ?? '') }
  }

  useEffect(() => {
    let live = true
    api.get<{ channel: ChannelView | null }>('/api/v1/virtual-office/whatsapp')
      .then(response => { if (!live) return; if (response.success !== false && response.data) { apply(response.data.channel); setLoaded(true) } else setHidden(true) })
      .catch(() => { if (live) setHidden(true) })
    return () => { live = false }
  }, [])

  async function save(replaceAddress: boolean) {
    if (replaceAddress && !window.confirm('Create a new address and verify token? Meta stops delivering until you paste the new ones.')) return
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await api.put<{ channel: ChannelView }>('/api/v1/virtual-office/whatsapp', { enabled, phoneNumberId: phone.trim(), ...(secret.trim() ? { appSecret: secret.trim() } : {}), replaceAddress })
      if (response.success !== false && response.data) { apply(response.data.channel); setMessage(replaceAddress ? 'New address created.' : 'Saved.') }
    } catch (failure) {
      setError(describeApiFailure(failure, 'The WhatsApp settings could not be saved.').message)
    } finally { setSaving(false) }
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setMessage('Copied.') } catch { setMessage('Select it and copy.') }
  }

  if (hidden || !loaded) return null
  const url = channel ? `${typeof window !== 'undefined' ? window.location.origin : ''}/api/webhooks/office/whatsapp/${channel.code}` : ''
  const dirty = !channel || enabled !== channel.enabled || phone.trim() !== (channel.phoneNumberId ?? '') || secret.trim() !== ''
  const field = 'w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm'
  const row = (label: string, value: string) => (
    <div className="grid gap-1">
      <p className="text-xs text-slate-600">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly value={value} onFocus={event => event.currentTarget.select()} className={`${field} max-w-xl`} />
        <Button type="button" size="sm" variant="outline" onClick={() => copy(value)}>Copy</Button>
      </div>
    </div>
  )

  return (
    <Card data-testid="whatsapp-channel-card">
      <CardContent className="grid gap-3 p-4">
        <div>
          <p className="text-sm font-semibold">WhatsApp</p>
          <p className="text-xs text-slate-500">A customer's WhatsApp message to your business number starts a run at your first desk. Replies are never sent on their own: a desk can only propose one, and a person approves it first. For that, give the employee your WhatsApp connection under App access. WhatsApp only allows free-text replies within 24 hours of the customer's last message.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} disabled={saving} data-testid="whatsapp-enabled" />
          WhatsApp is on
        </label>
        <div className="grid gap-1"><label className="text-xs text-slate-600" htmlFor="whatsapp-phone">Phone number ID (Meta dashboard, WhatsApp, API setup)</label>
          <input id="whatsapp-phone" inputMode="numeric" value={phone} onChange={event => setPhone(event.target.value)} disabled={saving} className={`${field} max-w-xs`} /></div>
        <div className="grid gap-1"><label className="text-xs text-slate-600" htmlFor="whatsapp-secret">Meta app secret (Meta dashboard, App settings, Basic){channel?.hasSecret ? ' - saved, leave empty to keep it' : ''}</label>
          <input id="whatsapp-secret" type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value)} disabled={saving} className={`${field} max-w-md`} /></div>
        {channel && (
          <div className="grid gap-2" data-testid="whatsapp-address">
            <p className="text-xs text-slate-500">In your Meta app, open WhatsApp, Configuration, and paste these. Subscribe to the "messages" field.</p>
            {row('Callback URL', url)}
            {row('Verify token', channel.verifyToken)}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" onClick={() => save(false)} disabled={saving || !dirty} data-testid="whatsapp-save">{channel ? 'Save' : 'Create address'}</Button>
          {channel && <Button type="button" size="sm" variant="outline" onClick={() => save(true)} disabled={saving}>New address</Button>}
          {message && <span className="text-xs text-emerald-700" role="status">{message}</span>}
          {error && <span className="text-xs text-red-600" role="alert">{error}</span>}
        </div>
      </CardContent>
    </Card>
  )
}
