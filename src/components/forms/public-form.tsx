'use client'

import { useState, type FormEvent } from 'react'
import type { FormField } from '@/lib/form-trigger'

interface Props {
  path: string
  form: { title: string; description: string; fields: FormField[] }
  embedded?: boolean
}

const INPUT_TYPE: Record<string, string> = { text: 'text', email: 'email', number: 'number', tel: 'tel', url: 'url' }

/** React renders every label and option as text, so nothing an editor types can become markup. */
export function PublicForm({ path, form, embedded = false }: Props) {
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [website, setWebsite] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [message, setMessage] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setState('sending'); setErrors({}); setMessage('')
    try {
      const res = await fetch(`/api/forms/${encodeURIComponent(path)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values, website }),
      })
      const data = await res.json().catch(() => ({})) as { message?: string; errors?: Record<string, string> }
      if (res.ok) { setState('done'); setMessage(data.message ?? ''); return }
      setErrors(data.errors ?? {})
      setMessage(data.message ?? 'Something went wrong. Please try again.')
      setState('idle')
    } catch {
      setMessage('Could not reach the server. Please try again.')
      setState('idle')
    }
  }

  const Wrapper = embedded ? 'div' : 'main'
  const wrapperClass = embedded ? 'w-full' : 'mx-auto max-w-xl px-4 py-12'

  if (state === 'done') {
    return (
      <Wrapper className={wrapperClass}>
        <p role="status" data-testid="form-success" className="rounded-lg border p-6 text-center">{message}</p>
      </Wrapper>
    )
  }

  return (
    <Wrapper className={wrapperClass}>
      {form.title && <h1 className="text-2xl font-semibold">{form.title}</h1>}
      {form.description && <p className="mt-2 text-sm opacity-80">{form.description}</p>}
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        {form.fields.map(field => {
          const id = `f-${field.name}`
          const err = errors[field.name]
          return (
            <div key={field.name}>
              {field.type === 'checkbox' ? (
                <label htmlFor={id} className="flex items-center gap-2 text-sm">
                  <input id={id} type="checkbox" checked={values[field.name] === true} onChange={e => setValues(v => ({ ...v, [field.name]: e.target.checked }))} />
                  <span>{field.label}{field.required ? ' *' : ''}</span>
                </label>
              ) : (
                <>
                  <label htmlFor={id} className="mb-1 block text-sm font-medium">{field.label}{field.required ? ' *' : ''}</label>
                  {field.type === 'textarea' ? (
                    <textarea id={id} rows={4} className="w-full rounded border px-3 py-2" value={String(values[field.name] ?? '')} onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))} />
                  ) : field.type === 'select' ? (
                    <select id={id} className="w-full rounded border px-3 py-2" value={String(values[field.name] ?? '')} onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))}>
                      <option value="">Choose...</option>
                      {(field.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <input id={id} type={INPUT_TYPE[field.type] ?? 'text'} className="w-full rounded border px-3 py-2" value={String(values[field.name] ?? '')} onChange={e => setValues(v => ({ ...v, [field.name]: e.target.value }))} />
                  )}
                </>
              )}
              {err && <p role="alert" className="mt-1 text-sm text-red-600">{err}</p>}
            </div>
          )
        })}
        {/* Honeypot: hidden from people and from screen readers. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px' }}>
          <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={e => setWebsite(e.target.value)} /></label>
        </div>
        {message && <p role="alert" className="text-sm text-red-600">{message}</p>}
        <button type="submit" disabled={state === 'sending'} className="rounded bg-black px-4 py-2 text-white disabled:opacity-60">
          {state === 'sending' ? 'Sending...' : 'Submit'}
        </button>
      </form>
    </Wrapper>
  )
}
