'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { parsePendingMcpRequests, type PendingMcpRequests } from '@/lib/mcp-tool-rows'

/** Fired by the MCP Servers page after a decision so the badge updates at once, not on the next poll. */
export const MCP_PENDING_CHANGED_EVENT = 'laylaflow:mcp-pending-changed'
const POLL_MS = 60_000
const EMPTY: PendingMcpRequests = { count: 0, items: [], soleReviewer: null }

/**
 * MCP tool call requests waiting for a decision. Only owners and admins may read them (the API
 * enforces it too); everyone else gets an empty result and no request is made. A failed request
 * keeps the last known value and never shows an error: this is a hint, not the source of truth.
 */
export function usePendingMcpRequests(enabled: boolean, refreshKey?: unknown): PendingMcpRequests & { refresh: () => Promise<void> } {
  const [state, setState] = useState<PendingMcpRequests>(EMPTY)

  const refresh = useCallback(async () => {
    if (!enabled) return
    try {
      const response = await api.get<unknown>('/api/v1/mcp-servers/pending-requests')
      if (response.success) setState(parsePendingMcpRequests(response.data))
    } catch { /* keep the last value */ }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    // First load is deferred one tick so no state is set synchronously inside the effect.
    const first = setTimeout(() => { void refresh() }, 0)
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    const onChanged = () => { void refresh() }
    window.addEventListener(MCP_PENDING_CHANGED_EVENT, onChanged)
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener(MCP_PENDING_CHANGED_EVENT, onChanged) }
  }, [enabled, refresh, refreshKey])

  // Not a reviewer: always empty, whatever was fetched before (for example after a role change).
  return { ...(enabled ? state : EMPTY), refresh }
}
