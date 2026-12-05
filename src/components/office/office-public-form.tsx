'use client'

// The page a customer sees at the office's public form link. React renders everything here as text, so nothing an
// owner typed into the title or intro can become markup.

import { useState, type FormEvent } from 'react'

const FIELD = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900'

export function OfficePublicForm({ code, title, intro }: { code: string; title: string; intro: string }) {
  const [values, setValues] = useState({ name: '', email: '', message: '' })
  const [website, setWebsite] = useState('')
  // One id per page load, so a double click sends one message, not two.
  const [submissionId] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now())))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [message, setMessage] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (state === 'sending') return
    setState('sending'); setErrors({}); setMessage('')
    try {
      const response = await fetch(`/api/office-forms/${encodeURIComponent(code)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, website, submissionId }),
      })
      const data = await response.json().catch(() => ({})) as { message?: string; errors?: Record<string, string> }
      if (response.ok) { setState('done'); setMessage(data.message ?? 'Thanks, we received your message.'); return }
      setErrors(data.errors ?? {})
      setMessage(data.message ?? 'Something went wrong. Please try again.')
      setState('idle')
    } catch {
      setMessage('Could not reach the server. Please try again.')
      setState('idle')
    }
  }

  if (state === 'done') {
    return (
      <main className="mx-auto max-w-xl px-4 py-12" data-testid="office-form-done">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-4 rounded-md bg-emerald-50 p-4 text-sm text-emerald-900" role="status">{message}</p>
      </main>
    )
  }

  const input = (name: 'name' | 'email', label: string, type: string, autoComplete: string) => (
    <div>
      <label htmlFor={`office-form-${name}`} className="mb-1 block text-sm font-medium">{label}</label>
      <input id={`office-form-${name}`} type={type} autoComplete={autoComplete} required maxLength={name === 'name' ? 120 : 200} value={values[name]} onChange={event => setValues(current => ({ ...current, [name]: event.target.value }))} className={FIELD} aria-invalid={Boolean(errors[name])} />
      {errors[name] && <p className="mt-1 text-xs text-red-600">{errors[name]}</p>}
    </div>
  )

  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {intro && <p className="mt-2 whitespace-pre-line text-sm text-slate-600">{intro}</p>}
      <form onSubmit={submit} className="mt-6 grid gap-4" noValidate>
        {input('name', 'Your name', 'text', 'name')}
        {input('email', 'Your email', 'email', 'email')}
        <div>
          <label htmlFor="office-form-message" className="mb-1 block text-sm font-medium">Your message</label>
          <textarea id="office-form-message" required rows={6} maxLength={4000} value={values.message} onChange={event => setValues(current => ({ ...current, message: event.target.value }))} className={FIELD} aria-invalid={Boolean(errors.message)} />
          {errors.message && <p className="mt-1 text-xs text-red-600">{errors.message}</p>}
        </div>
        {/* Trap for bots: people never see or reach this field. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="office-form-website">Website</label>
          <input id="office-form-website" tabIndex={-1} autoComplete="off" value={website} onChange={event => setWebsite(event.target.value)} />
        </div>
        {message && <p className="text-sm text-red-600" role="alert">{message}</p>}
        <button type="submit" disabled={state === 'sending'} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{state === 'sending' ? 'Sending…' : 'Send message'}</button>
      </form>
    </main>
  )
}
