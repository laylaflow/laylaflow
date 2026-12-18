'use client'

import { useEffect, useState } from 'react'

type Field = { label: string; value: string }
type ApprovalView = { message: string; expiresAt: string | null; fields: Field[]; files: string[] }

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; approval: ApprovalView }
  | { kind: 'unavailable'; message: string }
  | { kind: 'decided'; decision: 'approved' | 'rejected' }

export default function ClientApprovalPanel({ token }: { token: string }) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/client-approvals/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async res => {
        const body = await res.json().catch(() => ({}))
        if (cancelled) return
        if (res.ok && body.approval) setState({ kind: 'ready', approval: body.approval as ApprovalView })
        else setState({ kind: 'unavailable', message: String(body.error || 'This link is invalid or unavailable') })
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'unavailable', message: 'Could not load this approval. Check your connection and try again.' })
      })
    return () => { cancelled = true }
  }, [token])

  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/client-approvals/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: note.trim() }),
        cache: 'no-store',
      })
      const body = await res.json().catch(() => ({}))
      if (res.ok || res.status === 202) {
        setState({ kind: 'decided', decision })
      } else {
        setError(String(body.error || 'Could not record your decision. Try again.'))
      }
    } catch {
      setError('Could not record your decision. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  if (state.kind === 'loading') {
    return <Shell><p className="text-sm text-slate-500">Loading…</p></Shell>
  }
  if (state.kind === 'unavailable') {
    return <Shell><p className="text-sm text-slate-700">{state.message}</p></Shell>
  }
  if (state.kind === 'decided') {
    return (
      <Shell>
        <p className="text-base font-medium text-slate-900">
          {state.decision === 'approved' ? 'Thank you. You approved this request.' : 'Thank you. You rejected this request.'}
        </p>
        <p className="mt-2 text-sm text-slate-500">You can close this page.</p>
      </Shell>
    )
  }

  const { approval } = state
  return (
    <Shell>
      <h1 className="text-lg font-semibold text-slate-900">Approval request</h1>
      {approval.message && <p className="mt-2 text-sm text-slate-700 whitespace-pre-wrap">{approval.message}</p>}
      {approval.fields.length > 0 && (
        <dl className="mt-4 divide-y divide-slate-200 rounded-md border border-slate-200">
          {approval.fields.map((field, index) => (
            <div key={`${field.label}-${index}`} className="grid grid-cols-3 gap-2 px-3 py-2 text-sm">
              <dt className="col-span-1 text-slate-500 break-words">{field.label}</dt>
              <dd className="col-span-2 text-slate-900 break-words whitespace-pre-wrap">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {approval.files.length > 0 && (
        <div className="mt-4 text-sm text-slate-700">
          <p className="font-medium">Files submitted (names only)</p>
          <ul className="mt-1 list-disc pl-5">
            {approval.files.map((name, index) => <li key={`${name}-${index}`} className="break-all">{name}</li>)}
          </ul>
        </div>
      )}
      <label className="mt-4 block text-sm text-slate-700">
        Note (optional)
        <textarea
          value={note}
          onChange={e => setNote(e.target.value)}
          maxLength={2000}
          rows={3}
          className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm"
        />
      </label>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => decide('approved')}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => decide('rejected')}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm text-slate-900 disabled:opacity-50"
        >
          Reject
        </button>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        You can decide only once. {approval.expiresAt ? `This link expires ${new Date(approval.expiresAt).toLocaleString()}.` : ''}
      </p>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">{children}</div>
    </main>
  )
}
