'use client'

// The office's public form link: turn it on, say what the page says, copy the link, or replace it (the old link then
// stops working). Owners and admins only: for anyone else the card stays out of the way.

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

interface FormView { code: string; enabled: boolean; title: string; intro: string; thanks: string }

export function IntakeFormCard() {
  const [form, setForm] = useState<FormView | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const [title, setTitle] = useState('Contact us')
  const [intro, setIntro] = useState('')
  const [thanks, setThanks] = useState('Thanks, we received your message.')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  function apply(next: FormView | null) {
    setForm(next)
    if (next) { setEnabled(next.enabled); setTitle(next.title); setIntro(next.intro); setThanks(next.thanks) }
  }

  useEffect(() => {
    let live = true
    api.get<{ form: FormView | null }>('/api/v1/virtual-office/intake-form')
      .then(response => { if (!live) return; if (response.success !== false && response.data) { apply(response.data.form); setLoaded(true) } else setHidden(true) })
      .catch(() => { if (live) setHidden(true) })
    return () => { live = false }
  }, [])

  async function save(replaceLink: boolean) {
    if (replaceLink && !window.confirm('Replace the link? The old link stops working straight away.')) return
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await api.put<{ form: FormView }>('/api/v1/virtual-office/intake-form', { enabled, title, intro, thanks, replaceLink })
      if (response.success !== false && response.data) { apply(response.data.form); setMessage(replaceLink ? 'New link created.' : 'Saved.') }
    } catch (failure) {
      setError(describeApiFailure(failure, 'The form settings could not be saved.').message)
    } finally { setSaving(false) }
  }

  async function copy(link: string) {
    try { await navigator.clipboard.writeText(link); setMessage('Link copied.') } catch { setMessage('Select the link and copy it.') }
  }

  if (hidden || !loaded) return null
  const link = form ? `${typeof window !== 'undefined' ? window.location.origin : ''}/o/${form.code}` : ''
  const dirty = !form || enabled !== form.enabled || title !== form.title || intro !== form.intro || thanks !== form.thanks
  const field = 'w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm'

  return (
    <Card data-testid="intake-form-card">
      <CardContent className="grid gap-3 p-4">
        <div>
          <p className="text-sm font-semibold">Public contact form</p>
          <p className="text-xs text-slate-500">A page anyone can open without an account. It asks for a name, an email and a message, and each one starts a run on your office's intake. The link is private: share it only where you want it used, and replace it if it leaks. Your office needs an enabled intake trigger for messages to be picked up.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} disabled={saving} data-testid="intake-form-enabled" />
          Form is on
        </label>
        <div className="grid gap-1"><label className="text-xs text-slate-600" htmlFor="intake-form-title">Page title</label>
          <input id="intake-form-title" value={title} maxLength={80} onChange={event => setTitle(event.target.value)} disabled={saving} className={field} /></div>
        <div className="grid gap-1"><label className="text-xs text-slate-600" htmlFor="intake-form-intro">Intro text (optional)</label>
          <textarea id="intake-form-intro" rows={2} value={intro} maxLength={500} onChange={event => setIntro(event.target.value)} disabled={saving} className={field} /></div>
        <div className="grid gap-1"><label className="text-xs text-slate-600" htmlFor="intake-form-thanks">Thank-you message</label>
          <input id="intake-form-thanks" value={thanks} maxLength={300} onChange={event => setThanks(event.target.value)} disabled={saving} className={field} /></div>
        {form && (
          <div className="grid gap-1" data-testid="intake-form-link">
            <p className="text-xs text-slate-600">Your link {form.enabled ? '' : '(off until you save it as on)'}</p>
            <div className="flex flex-wrap items-center gap-2">
              <input readOnly value={link} onFocus={event => event.currentTarget.select()} className={`${field} max-w-md`} />
              <Button type="button" size="sm" variant="outline" onClick={() => copy(link)}>Copy</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => save(true)} disabled={saving}>Replace link</Button>
            </div>
          </div>
        )}
        <div className="flex items-center gap-3">
          <Button type="button" size="sm" onClick={() => save(false)} disabled={saving || !dirty} data-testid="intake-form-save">{form ? 'Save' : 'Create link'}</Button>
          {message && <span className="text-xs text-emerald-700" role="status">{message}</span>}
          {error && <span className="text-xs text-red-600" role="alert">{error}</span>}
        </div>
      </CardContent>
    </Card>
  )
}
