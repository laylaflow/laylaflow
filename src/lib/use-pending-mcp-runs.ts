'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

export const MCP_RUNS_CHANGED_EVENT = 'flowpilot:mcp-runs-changed'
const POLL_MS = 60_000

export interface PendingMcpRun {
  id: string; workflowName: string; tokenName: string; inputPreview: string; inputTruncated: boolean
  requestedByYou: boolean; createdAt: string; expiresAt: string
}
export interface PendingMcpRuns { count: number; items: PendingMcpRun[]; soleReviewer: boolean | null }
const EMPTY: PendingMcpRuns = { count: 0, items: [], soleReviewer: null }

/** Defensive parse: a malformed reply shows nothing instead of breaking the page. */
export function parsePendingMcpRuns(data: unknown): PendingMcpRuns {
  const raw = (data && typeof data === 'object' ? data : {}) as { count?: unknown; items?: unknown; soleReviewer?: unknown }
  const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((item): PendingMcpRun[] => {
    const row = item as Partial<PendingMcpRun> | null
    if (!row || typeof row.id !== 'string') return []
    return [{
      id: row.id, workflowName: typeof row.workflowName === 'string' ? row.workflowName : 'Workflow',
      tokenName: typeof row.tokenName === 'string' ? row.tokenName : 'Service token',
      inputPreview: typeof row.inputPreview === 'string' ? row.inputPreview : '', inputTruncated: row.inputTruncated === true,
      requestedByYou: row.requestedByYou === true,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '', expiresAt: typeof row.expiresAt === 'string' ? row.expiresAt : '',
    }]
  })
  const count = typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count >= 0 ? Math.floor(raw.count) : items.length
  return { count, items, soleReviewer: typeof raw.soleReviewer === 'boolean' ? raw.soleReviewer : null }
}

/** MCP runs waiting for approval. Owners and admins only; everyone else gets an empty result and no request. */
export function usePendingMcpRuns(enabled: boolean, refreshKey?: unknown): PendingMcpRuns & { refresh: () => Promise<void> } {
  const [state, setState] = useState<PendingMcpRuns>(EMPTY)
  const refresh = useCallback(async () => {
    if (!enabled) return
    try {
      const response = await api.get<unknown>('/api/v1/mcp-run-requests')
      if (response.success) setState(parsePendingMcpRuns(response.data))
    } catch { /* keep the last value */ }
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    const first = setTimeout(() => { void refresh() }, 0)
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    const onChanged = () => { void refresh() }
    window.addEventListener(MCP_RUNS_CHANGED_EVENT, onChanged)
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener(MCP_RUNS_CHANGED_EVENT, onChanged) }
  }, [enabled, refresh, refreshKey])
  return { ...(enabled ? state : EMPTY), refresh }
}
