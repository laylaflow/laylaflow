'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

interface LeadForm { id: string; name: string; status: string }
interface LeadFormsResponse { forms: LeadForm[]; pageId: string; pageName: string | null }

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; forms: LeadForm[]; pageName: string | null }
  | { kind: 'error'; message: string }

/**
 * Lead form chooser for the Lead Ads trigger. The list comes from the Facebook Page behind the
 * chosen connection; if it cannot be loaded the person sees why and can still type a form ID.
 */
export function LeadFormPicker({ credentialId, value, onChange }: {
  credentialId: string
  value: string
  onChange: (formId: string) => void
}) {
  const [state, setState] = useState<State>(() => (credentialId ? { kind: 'loading' } : { kind: 'idle' }))
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${credentialId}:${attempt}`
  const [lastRequestKey, setLastRequestKey] = useState(requestKey)

  // Reset the view state when the connection or retry attempt changes.
  // Adjusting during render (not in an effect) avoids a cascading committed
  // render and keeps the spinner in sync with the request about to start.
  if (requestKey !== lastRequestKey) {
    setLastRequestKey(requestKey)
    setState(credentialId ? { kind: 'loading' } : { kind: 'idle' })
  }

  useEffect(() => {
    if (!credentialId) return
    let cancelled = false
    api.get<LeadFormsResponse>(`/api/v1/credentials/${encodeURIComponent(credentialId)}/lead-forms`)
      .then(response => {
        if (cancelled) return
        if (response.success && response.data) setState({ kind: 'ready', forms: response.data.forms, pageName: response.data.pageName })
        else setState({ kind: 'error', message: 'The lead forms could not be loaded.' })
      })
      .catch(error => {
        if (!cancelled) setState({ kind: 'error', message: error instanceof Error ? error.message : 'The lead forms could not be loaded.' })
      })
    return () => { cancelled = true }
  }, [credentialId, attempt])

  const validId = /^\d{5,30}$/.test(value.trim())
  const known = state.kind === 'ready' && state.forms.some(form => form.id === value)

  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-slate-500">Lead form</Label>
      {state.kind === 'ready' && state.forms.length > 0 && (
        <Select value={known ? value : ''} onValueChange={onChange}>
          <SelectTrigger size="sm" className="w-full text-xs" aria-label="Lead form"><SelectValue placeholder={state.pageName ? `Choose a form on ${state.pageName}` : 'Choose a form'} /></SelectTrigger>
          <SelectContent>
            {state.forms.map(form => <SelectItem key={form.id} value={form.id}>{form.name}{form.status && form.status !== 'ACTIVE' ? ` (${form.status.toLowerCase()})` : ''}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      {state.kind === 'ready' && state.forms.length === 0 && (
        <p className="text-[10px] text-amber-700">No lead forms were found on {state.pageName ?? 'this Page'}. Create one in Meta Ads Manager, or enter a form ID below.</p>
      )}
      {state.kind === 'loading' && <p role="status" className="text-[10px] text-slate-500">Loading lead forms…</p>}
      {state.kind === 'idle' && <p className="text-[10px] text-slate-500">Choose a connection first to see its lead forms.</p>}
      {state.kind === 'error' && (
        <p role="alert" className="text-[10px] text-rose-600">
          {state.message} <button type="button" className="underline" onClick={() => setAttempt(n => n + 1)}>Try again</button>
        </p>
      )}
      {(state.kind === 'error' || state.kind === 'idle' || (state.kind === 'ready' && (state.forms.length === 0 || !known))) && (
        <Input
          value={value}
          onChange={event => onChange(event.target.value)}
          className="h-8 text-xs font-mono"
          placeholder="Or enter a numeric lead form ID"
          aria-label="Lead form ID"
          aria-invalid={!validId}
        />
      )}
      <p className="text-[10px] text-slate-500">New leads on this form start the workflow. The connection needs lead access on the Page.</p>
    </div>
  )
}
