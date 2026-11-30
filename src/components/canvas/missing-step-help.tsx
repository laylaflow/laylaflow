'use client'

import { useState } from 'react'
import { Globe, Send } from 'lucide-react'
import { api } from '@/lib/api-client'
import { Input } from '@/components/ui/input'

/**
 * Shown when a step search finds nothing. The user never hits a dead end: they can call the
 * app's API directly with an HTTP Request step, and tell us which app to build next.
 */
export function MissingStepHelp({ query, canAddHttp, onAddHttp }: {
  query: string
  canAddHttp: boolean
  onAddHttp: () => void
}) {
  const [note, setNote] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [message, setMessage] = useState('')
  const wanted = query.trim().slice(0, 120)

  async function send() {
    setState('sending')
    try {
      await api.post('/api/v1/app-requests', { query: wanted, note: note.trim() })
      setState('sent')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not send your request.')
      setState('error')
    }
  }

  return (
    <div className="space-y-3 py-6 text-center" data-testid="missing-step-help">
      <p className="text-sm text-slate-600 dark:text-slate-300">Nothing matches “{wanted}”.</p>
      {canAddHttp && (
        <button
          type="button"
          onClick={onAddHttp}
          className="mx-auto flex w-full max-w-sm items-start gap-3 rounded-lg border border-slate-200 p-3 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-900"
        >
          <Globe className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
          <span className="min-w-0">
            <span className="block text-sm font-medium">Call its API with an HTTP Request step</span>
            <span className="block text-xs text-slate-500">Works with any app that has an API. You add the address and your key.</span>
          </span>
        </button>
      )}
      <div className="mx-auto w-full max-w-sm rounded-lg border border-slate-200 p-3 text-left dark:border-slate-700">
        {state === 'sent' ? (
          <p className="text-sm text-emerald-700 dark:text-emerald-400">Thanks. We recorded your request for “{wanted}”.</p>
        ) : (
          <>
            <p className="text-sm font-medium">Request “{wanted}”</p>
            <p className="mb-2 text-xs text-slate-500">Tell us what you want to do with it. We build the most requested apps first.</p>
            <Input value={note} onChange={event => setNote(event.target.value)} maxLength={1000} placeholder="Optional: what should it do?" aria-label="What should it do?" className="mb-2 h-8 text-xs" />
            <button
              type="button"
              disabled={state === 'sending' || !wanted}
              onClick={send}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
            >
              <Send className="h-3 w-3" /> {state === 'sending' ? 'Sending' : 'Send request'}
            </button>
            {state === 'error' && <p className="mt-2 text-xs text-red-600">{message}</p>}
          </>
        )}
      </div>
    </div>
  )
}
