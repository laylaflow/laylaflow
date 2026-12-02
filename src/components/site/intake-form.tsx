'use client'

import { useState, type FormEvent } from 'react'

export interface IntakeField {
  name: string
  label: string
  type: 'text' | 'email' | 'url' | 'select' | 'textarea'
  required?: boolean
  placeholder?: string
  options?: string[]
  help?: string
}

interface Props {
  /** Absolute API path that accepts { values, website } JSON and returns { success, message, errors }. */
  endpoint: string
  fields: IntakeField[]
  submitLabel: string
  successTitle: string
  successBody: string
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const URL_PATTERN = /^https?:\/\/\S+\.\S+/i

/**
 * Built-in intake form for /builders and /invest. Same safety posture as the
 * public form component: every label and option renders as text, a honeypot
 * field never reaches humans, and server-side validation errors come back
 * keyed by field name and render inline.
 */
export function IntakeForm({ endpoint, fields, submitLabel, successTitle, successBody }: Props) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [website, setWebsite] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [message, setMessage] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    const next: Record<string, string> = {}
    for (const f of fields) {
      const v = (values[f.name] ?? '').trim()
      if (f.required && !v) next[f.name] = 'This field is required'
      else if (f.required && f.type === 'email' && !EMAIL_PATTERN.test(v)) next[f.name] = 'Enter a valid email address'
      else if (f.required && f.type === 'url' && !URL_PATTERN.test(v)) next[f.name] = 'Enter a full URL starting with https://'
    }
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setState('sending'); setErrors({}); setMessage('')
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values, website }),
      })
      const data = await res.json().catch(() => ({})) as { message?: string; errors?: Record<string, string> }
      if (res.ok) { setState('done'); return }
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
      <div role="status" data-testid="intake-success" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-8 text-center dark:border-emerald-900 dark:bg-emerald-950/40">
        <p className="text-lg font-semibold text-emerald-800 dark:text-emerald-200">{successTitle}</p>
        <p className="mt-2 text-sm text-emerald-700 dark:text-emerald-300">{successBody}</p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} noValidate data-testid="intake-form" className="space-y-4">
      {fields.map(field => {
        const id = `intake-${field.name}`
        const err = errors[field.name]
        return (
          <div key={field.name}>
            <label htmlFor={id} className="mb-1 block text-sm font-medium">
              {field.label}{field.required ? ' *' : ''}
            </label>
            {field.type === 'textarea' ? (
              <textarea
                id={id}
                rows={4}
                placeholder={field.placeholder}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-violet-500 dark:border-slate-700 dark:bg-slate-950"
                value={values[field.name] ?? ''}
                onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))}
              />
            ) : field.type === 'select' ? (
              <select
                id={id}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-violet-500 dark:border-slate-700 dark:bg-slate-950"
                value={values[field.name] ?? ''}
                onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))}
              >
                <option value="">Choose...</option>
                {(field.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : (
              <input
                id={id}
                type={field.type}
                placeholder={field.placeholder}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition-colors focus:border-violet-500 dark:border-slate-700 dark:bg-slate-950"
                value={values[field.name] ?? ''}
                onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))}
              />
            )}
            {field.help && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{field.help}</p>}
            {err && <p role="alert" className="mt-1 text-sm text-red-600">{err}</p>}
          </div>
        )
      })}
      {/* Honeypot: hidden from people and from screen readers. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px' }}>
        <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} /></label>
      </div>
      {message && <p role="alert" className="text-sm text-red-600">{message}</p>}
      <button
        type="submit"
        disabled={state === 'sending'}
        className="w-full rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 px-6 py-3 font-semibold text-white shadow-lg shadow-violet-500/20 transition-all hover:from-violet-500 hover:to-indigo-500 disabled:opacity-60 sm:w-auto"
      >
        {state === 'sending' ? 'Sending...' : submitLabel}
      </button>
    </form>
  )
}
