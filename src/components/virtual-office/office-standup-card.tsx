'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

interface Digest {
  agentRunsTotal: number; agentRunsCompleted: number; agentRunsFailed: number
  toolCallsTotal: number; proposalsPending: number; proposalsApproved: number; proposalsRejected: number
  agentDesksActive: number
}

/** End-of-day standup: what the AI employees did today. Owners and admins only. */
export function OfficeStandupCard({ canManage }: { canManage: boolean }) {
  const [digest, setDigest] = useState<Digest | null>(null)
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    const result = await api.get<Digest>('/api/v1/virtual-office/standup')
    if (result.success && result.data) { setDigest(result.data); setFailed(false) } else setFailed(true)
  }, [])

  useEffect(() => { if (canManage && open) void load().catch(() => setFailed(true)) }, [canManage, open, load])
  if (!canManage) return null

  const cells = digest ? [
    { label: 'Runs today', value: digest.agentRunsTotal },
    { label: 'Completed', value: digest.agentRunsCompleted },
    { label: 'Failed', value: digest.agentRunsFailed },
    { label: 'Tool calls', value: digest.toolCallsTotal },
    { label: 'Awaiting your sign-off', value: digest.proposalsPending },
    { label: 'Approved / rejected', value: `${digest.proposalsApproved} / ${digest.proposalsRejected}` },
  ] : []

  return (
    <section data-testid="office-standup-card" aria-label="Daily standup" className="mb-4 rounded-xl border border-white/10 bg-slate-900/60 px-4 py-3">
      <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open} className="flex w-full items-center justify-between text-left">
        <span className="text-xs font-semibold text-slate-100">Daily standup</span>
        <span className="text-[10px] text-violet-300">{open ? 'Hide' : 'Show today'}</span>
      </button>
      {open && (
        failed ? <p role="status" className="mt-2 text-[10px] text-amber-300">The standup could not be loaded.</p>
        : !digest ? <p className="mt-2 text-[10px] text-slate-500">Loading…</p>
        : (
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {cells.map(cell => (
              <div key={cell.label} className="rounded-lg border border-white/5 bg-black/20 px-3 py-2">
                <p className="text-base font-semibold tabular-nums text-slate-100">{cell.value}</p>
                <p className="text-[10px] text-slate-500">{cell.label}</p>
              </div>
            ))}
          </div>
        )
      )}
    </section>
  )
}
