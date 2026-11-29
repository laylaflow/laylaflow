'use client'

// ===== Virtual Office — live floor updates over Supabase Realtime =====
//
// Subscribes to postgres_changes on the office tables (migration 0185 joins
// them to the supabase_realtime publication; authenticated holds SELECT so
// Realtime can evaluate the is_org_member RLS policies against the
// subscriber's JWT). Any desk status flip, run transition, approval decision
// or archive pulse triggers a debounced, silent snapshot refresh — the
// blueprint reflects the office within a moment of the change. The 12s poll
// in use-office-floor stays as the fallback for environments where realtime
// is unavailable (missing env keys, offline, expired session).

import { useEffect, useRef, useState } from 'react'
import { createClient, type RealtimeChannel } from '@supabase/supabase-js'
import { getAccessToken, onAccessTokenChange, tryRefreshSession } from '@/lib/api-client'
import { msUntilExpiry } from '@/hooks/use-canvas-socket'

/** Tables whose changes should wake the floor. Mirrors migration 0185. */
const OFFICE_TABLES = [
  'virtual_office_departments',
  'virtual_office_rooms',
  'virtual_office_desks',
  'virtual_office_agents',
  'virtual_office_runs',
  'virtual_office_desk_events',
  'virtual_office_knowledge_stations',
  'virtual_office_state',
] as const

/** Coalesce bursts of changes (a run touches many rows) into one refresh. */
const INVALIDATE_DEBOUNCE_MS = 500

export interface UseOfficeRealtimeOptions {
  /** The subscriber's organization; null disables the subscription. */
  orgId: string | null
  /** Master switch (e.g. false until the session user is known). */
  enabled: boolean
  /** Called (debounced) whenever any office table changes. */
  onInvalidate: () => void
}

export function useOfficeRealtime({ orgId, enabled, onInvalidate }: UseOfficeRealtimeOptions): { live: boolean } {
  const [live, setLive] = useState(false)
  const invalidateRef = useRef(onInvalidate)
  useEffect(() => { invalidateRef.current = onInvalidate }, [onInvalidate])

  useEffect(() => {
    if (!enabled || !orgId) return
    const token = getAccessToken()
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    // No Supabase env or session yet: stay in polling mode, never throw.
    if (!token || !url || !anonKey) return

    let disposed = false
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    let channel: RealtimeChannel | null = null
    const client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    const invalidate = () => {
      if (disposed) return
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        if (!disposed) invalidateRef.current()
      }, INVALIDATE_DEBOUNCE_MS)
    }

    void client.realtime.setAuth(token).then(() => {
      if (disposed) return
      // postgres_changes delivers only rows the subscriber can read (RLS),
      // so org isolation holds without any extra channel config.
      channel = client.channel(`virtual-office-floor:${orgId}`)
      for (const table of OFFICE_TABLES) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, invalidate)
      }
      channel.subscribe(state => {
        if (state === 'SUBSCRIBED') setLive(true)
        else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT' || state === 'CLOSED') setLive(false)
      })
    }).catch(() => setLive(false))

    // Realtime authorizes with the access token, which expires (~1h). Push
    // refreshed tokens to the open connection and refresh a few minutes
    // before expiry so a long-lived tab never silently falls back to polling.
    const unsubscribe = onAccessTokenChange(next => {
      if (next && !disposed) void client.realtime.setAuth(next)
    })
    const scheduleTokenRefresh = () => {
      if (disposed) return
      const delay = Math.max(30_000, msUntilExpiry(getAccessToken()) - 5 * 60_000)
      refreshTimer = setTimeout(async () => {
        await tryRefreshSession()
        scheduleTokenRefresh()
      }, Math.min(delay, 2_147_000_000))
    }
    scheduleTokenRefresh()

    return () => {
      disposed = true
      if (debounceTimer) clearTimeout(debounceTimer)
      if (refreshTimer) clearTimeout(refreshTimer)
      unsubscribe()
      if (channel) void client.removeChannel(channel)
      setLive(false)
    }
  }, [enabled, orgId])

  return { live }
}
