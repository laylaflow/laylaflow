'use client'

import { useState, type FormEvent } from 'react'
import type { FormField } from '@/lib/form-trigger'

interface Props {
  path: string
  form: { title: string; description: string; fields: FormField[]; locked?: boolean }
  embedded?: boolean
}

const INPUT_TYPE: Record<string, string> = { text: 'text', email: 'email', number: 'number', tel: 'tel', url: 'url' }

/** React renders every label and option as text, so nothing an editor types can become markup. */
export function PublicForm({ path, form, embedded = false }: Props) {
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [website, setWebsite] = useState('')
  const [files, setFiles] = useState<Record<string, File>>({})
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [message, setMessage] = useState('')
  const [passcode, setPasscode] = useState('')
  const [unlocking, setUnlocking] = useState(false)
  const [unlockError, setUnlockError] = useState('')

  /** Unlocks with the passcode. The server sets a 24-hour cookie for this form, then the page reloads with the fields. */
  async function unlock(e: FormEvent) {
    e.preventDefault()
    setUnlocking(true); setUnlockError('')
    try {
      const res = await fetch(`/api/forms/${encodeURIComponent(path)}/unlock`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode }),
      })
      const data = await res.json().catch(() => ({})) as { message?: string }
      if (res.ok) { window.location.reload(); return }
      setUnlockError(data.message ?? 'Could not unlock this form.')
      setPasscode('')
    } catch {
      setUnlockError('Could not reach the server. Please try again.')
    } finally {
      setUnlocking(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setState('sending'); setErrors({}); setMessage('')
    try {
      const hasFiles = Object.keys(files).length > 0
      const payload = new FormData()
      payload.append('values', JSON.stringify(values)); payload.append('website', website)
      for (const [name, file] of Object.entries(files)) payload.append(name, file as File)
      // The browser sets the multipart boundary itself, so no Content-Type is given for uploads.
      const init: RequestInit = hasFiles
        ? { method: 'POST', body: payload }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, website }) }
      const res = await fetch(`/api/forms/${encodeURIComponent(path)}`, init)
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

  if (form.locked) {
    return (
      <Wrapper className={wrapperClass}>
        {form.title && <h1 className="text-2xl font-semibold">{form.title}</h1>}
        {form.description && <p className="mt-2 text-sm opacity-80">{form.description}</p>}
        <form onSubmit={unlock} className="mt-6 space-y-4" noValidate>
          <label className="block text-sm">
            Passcode
            <input
              type="password"
              autoComplete="off"
              value={passcode}
              onChange={e => setPasscode(e.target.value)}
              className="mt-1 block w-full rounded border px-3 py-2"
              required
            />
          </label>
          {unlockError && <p role="alert" className="text-sm text-red-600">{unlockError}</p>}
          <button type="submit" disabled={unlocking || passcode.length === 0} className="rounded bg-black px-4 py-2 text-white disabled:opacity-60">
            {unlocking ? 'Checking...' : 'Unlock form'}
          </button>
        </form>
      </Wrapper>
    )
  }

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
                  {field.type === 'file' ? (
                    <input id={id} type="file" accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.json,.docx,.xlsx,.pptx" onChange={e => { const f = e.target.files?.[0]; setFiles(prev => { const next = { ...prev }; if (f) next[field.name] = f; else delete next[field.name]; return next }) }} />
                  ) : field.type === 'textarea' ? (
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
