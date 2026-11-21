'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'

/** Fired by the Agent Memory page after an approval or deletion so the badge updates at once, not on the next poll. */
export const MEMORY_PENDING_CHANGED_EVENT = 'laylaflow:memory-pending-changed'
const POLL_MS = 60_000

/** Defensive parse: anything unexpected shows no badge instead of breaking the sidebar. */
export const parsePendingMemoryCount = (data: unknown): number => {
  const count = data && typeof data === 'object' ? (data as { count?: unknown }).count : undefined
  return typeof count === 'number' && Number.isFinite(count) && count >= 1 ? Math.floor(count) : 0
}

/**
 * Suggestions waiting for the signed-in person. A failed request keeps the last known value and never
 * shows an error: this is a hint, not the source of truth.
 */
export function usePendingMemorySuggestions(enabled: boolean, refreshKey?: unknown): number {
  const [count, setCount] = useState(0)
  const refresh = useCallback(async () => {
    if (!enabled) return
    try {
      const response = await api.get<unknown>('/api/v1/ai/memory/pending-count')
      if (response.success) setCount(parsePendingMemoryCount(response.data))
    } catch { /* keep the last value */ }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    const first = setTimeout(() => { void refresh() }, 0)
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    const onChanged = () => { void refresh() }
    window.addEventListener(MEMORY_PENDING_CHANGED_EVENT, onChanged)
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener(MEMORY_PENDING_CHANGED_EVENT, onChanged) }
  }, [enabled, refresh, refreshKey])

  return enabled ? count : 0
}
