'use client'

import { useCallback, useEffect, useState } from 'react'
import { api, ApiClientError, getAccessToken, onAccessTokenChange, tryRefreshSession } from '@/lib/api-client'
import LoginPage from '@/components/auth/login-page'
import { Button } from '@/components/ui/button'

interface AuthorizeInfo {
  clientName: string
  returnsTo: string
  canApprove: boolean
  defaultScopes: string[]
  optionalScopes: string[]
}

// Plain words for each permission. Nothing here promises more than the server enforces.
const SCOPE_TEXT: Record<string, string> = {
  'mcp:access': 'Connect to your workspace',
  'workflows:read': 'See your workflows',
  'workflows:write': 'Create and edit workflows. It can switch one on only when a person would not need to confirm it first.',
  'credentials:read': 'See the names of your connected accounts. It never sees passwords or keys.',
  'executions:read': 'See the results of runs',
  'mcp:execute': 'Start runs of workflows it built. Each run still waits for your approval.',
}

type Phase = 'loading' | 'signin' | 'ready' | 'error' | 'redirecting'

export function AuthorizeAssistant() {
  const [phase, setPhase] = useState<Phase>('loading')
  const [info, setInfo] = useState<AuthorizeInfo | null>(null)
  const [error, setError] = useState('')
  const [allowRun, setAllowRun] = useState(false)
  const [busy, setBusy] = useState(false)

  const query = typeof window === 'undefined' ? '' : window.location.search

  const loadInfo = useCallback(async () => {
    try {
      const res = await api.get<AuthorizeInfo>(`/api/v1/oauth-server/authorize${query}`)
      if (!res.success || !res.data) throw new Error('This sign-in link is not valid.')
      setInfo(res.data)
      setPhase('ready')
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'This sign-in link is not valid.')
      setPhase('error')
    }
  }, [query])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const token = getAccessToken() ?? await tryRefreshSession()
      if (cancelled) return
      if (token) await loadInfo()
      else setPhase('signin')
    })()
    const stop = onAccessTokenChange((token) => { if (token) { setPhase('loading'); void loadInfo() } })
    return () => { cancelled = true; stop() }
  }, [loadInfo])

  async function decide(approve: boolean) {
    if (!info) return
    setBusy(true)
    const params = new URLSearchParams(query)
    const granted = [...info.defaultScopes, ...(allowRun && info.optionalScopes.includes('mcp:execute') ? ['mcp:execute'] : [])]
    try {
      const res = await api.post<{ redirectTo: string }>('/api/v1/oauth-server/authorize', {
        client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'), response_type: params.get('response_type'),
        code_challenge: params.get('code_challenge'), code_challenge_method: params.get('code_challenge_method'),
        scope: params.get('scope') || undefined, state: params.get('state') || undefined, approve, grantedScopes: granted,
      })
      if (!res.success || !res.data) throw new Error('Could not finish. Please try again.')
      setPhase('redirecting')
      window.location.assign(res.data.redirectTo)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not finish. Please try again.')
      setPhase('error')
      setBusy(false)
    }
  }

  if (phase === 'signin') {
    return (
      <div>
        <p className="mx-auto max-w-md px-4 pt-8 text-center text-sm text-slate-600 dark:text-slate-300">Sign in to LaylaFlow to finish connecting your assistant.</p>
        <LoginPage />
      </div>
    )
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-950">
        {phase === 'loading' || phase === 'redirecting' ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{phase === 'loading' ? 'Checking the request…' : 'Taking you back…'}</p>
        ) : null}

        {phase === 'error' ? (
          <div>
            <h1 className="text-lg font-semibold">We could not connect this assistant</h1>
            <p role="alert" className="mt-2 text-sm text-slate-600 dark:text-slate-300">{error}</p>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">Go back to your assistant and start the connection again.</p>
          </div>
        ) : null}

        {phase === 'ready' && info ? (
          <div>
            <h1 className="text-lg font-semibold">Connect {info.clientName} to LaylaFlow?</h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              After you approve, you go back to <strong>{info.returnsTo}</strong>. Only approve if you started this from your assistant.
            </p>
            <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
              LaylaFlow has not verified this app. The name “{info.clientName}” was chosen by the app itself, so check that the address above is the one you expect.
            </p>
            {!info.canApprove ? (
              <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">Only an owner or admin of this workspace can connect an assistant. Ask one of them to do it.</p>
            ) : (
              <>
                <h2 className="mt-5 text-sm font-medium">It will be able to</h2>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-700 dark:text-slate-200">
                  {info.defaultScopes.map(scope => <li key={scope}>{SCOPE_TEXT[scope] ?? scope}</li>)}
                </ul>
                {info.optionalScopes.includes('mcp:execute') ? (
                  <label className="mt-4 flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={allowRun} onChange={e => setAllowRun(e.target.checked)} />
                    <span>{SCOPE_TEXT['mcp:execute']}</span>
                  </label>
                ) : null}
                <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">The sign-in lasts one hour and renews itself. You can disconnect it any time from your API tokens, and it stops within the hour.</p>
              </>
            )}
            <div className="mt-6 flex gap-3">
              {info.canApprove ? <Button disabled={busy} onClick={() => decide(true)}>Approve</Button> : null}
              <Button variant="outline" disabled={busy} onClick={() => decide(false)}>Cancel</Button>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  )
}
