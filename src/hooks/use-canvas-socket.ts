'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient, type RealtimeChannel } from '@supabase/supabase-js'
import { getAccessToken, onAccessTokenChange, tryRefreshSession } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'

export type PresenceMember = {
  userId: string
  displayName: string
  status: 'online' | 'busy'
}

export type PresenceCursor = {
  userId: string
  displayName: string
  x: number
  y: number
}

type Options = {
  /** The presence room to join (null = offline, no realtime). */
  room: string | null
  /** Node-position broadcasts for this workflow id are applied; others are ignored. */
  workflowId?: string | null
  onWorkflowNodePosition?: (nodeId: string, position: { x: number; y: number }, committed: boolean) => void
  /** A teammate saved this workflow; `version` is the stored version after their save. */
  onWorkflowSaved?: (version: number, byUserId: string) => void
}

/** Milliseconds until a JWT's `exp`, or 50 minutes when it cannot be read. */
export function msUntilExpiry(token: string | null): number {
  const fallback = 50 * 60_000
  if (!token) return fallback
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const exp = Number((JSON.parse(atob(payload)) as { exp?: number }).exp)
    return Number.isFinite(exp) ? Math.max(0, exp * 1000 - Date.now()) : fallback
  } catch {
    return fallback
  }
}

/**
 * Canvas co-editing realtime: org-wide presence, live cursors and remote
 * node-position updates for the selected workflow. The channel name is kept
 * stable so concurrent tabs keep seeing each other across deploys.
 */
export function useCanvasSocket({ room, workflowId, onWorkflowNodePosition, onWorkflowSaved }: Options) {
  const user = useAppStore(state => state.user)
  const [connected, setConnected] = useState(false)
  const [presence, setPresence] = useState<PresenceMember[]>([])
  const [cursors, setCursors] = useState<Record<string, PresenceCursor>>({})
  const channelRef = useRef<RealtimeChannel | null>(null)
  const lastCursorAt = useRef(0)
  const lastNodePositionAt = useRef(0)
  const nodePositionRef = useRef(onWorkflowNodePosition)

  useEffect(() => { nodePositionRef.current = onWorkflowNodePosition }, [onWorkflowNodePosition])
  const savedRef = useRef(onWorkflowSaved)
  useEffect(() => { savedRef.current = onWorkflowSaved }, [onWorkflowSaved])

  useEffect(() => {
    if (!room || !user?.id || !user.orgId) return
    const token = getAccessToken()
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    if (!token || !url || !anonKey) return

    let disposed = false
    let channel: RealtimeChannel | null = null
    const client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })

    void client.realtime.setAuth(token).then(() => {
      if (disposed) return
      channel = client.channel(`virtual-office:${user.orgId}`, {
        config: { private: true, presence: { key: user.id } },
      })
      channelRef.current = channel

      channel
        .on('presence', { event: 'sync' }, () => {
          const values = Object.values(channel!.presenceState()).flat() as unknown as PresenceMember[]
          const unique = new Map(values.filter(value => value.userId && value.userId !== user.id).map(value => [value.userId, value]))
          setPresence([...unique.values()])
          setCursors(current => Object.fromEntries(
            Object.entries(current).filter(([id]) => unique.has(id)),
          ))
        })
        .on('broadcast', { event: 'workflow-node-position' }, ({ payload }) => {
          const update = payload as { userId?: string; workflowId?: string; nodeId?: string; position?: { x: number; y: number }; committed?: boolean }
          if (!workflowId || update.workflowId !== workflowId || !update.nodeId ||
              !Number.isFinite(update.position?.x) || !Number.isFinite(update.position?.y)) return
          const state = channel!.presenceState()
          if (!update.userId || !Object.prototype.hasOwnProperty.call(state, update.userId)) return
          nodePositionRef.current?.(update.nodeId, { x: update.position!.x, y: update.position!.y }, Boolean(update.committed))
        })
        .on('broadcast', { event: 'workflow-saved' }, ({ payload }) => {
          const saved = payload as { userId?: string; workflowId?: string; version?: number }
          if (!workflowId || saved.workflowId !== workflowId || !saved.userId || saved.userId === user.id ||
              !Number.isFinite(saved.version)) return
          const state = channel!.presenceState()
          if (!Object.prototype.hasOwnProperty.call(state, saved.userId)) return
          savedRef.current?.(saved.version as number, saved.userId)
        })
        .on('broadcast', { event: 'cursor' }, ({ payload }) => {
          const cursor = payload as PresenceCursor
          if (!cursor?.userId || cursor.userId === user.id) return
          const state = channel!.presenceState()
          if (!Object.prototype.hasOwnProperty.call(state, cursor.userId)) return
          const member = (state[cursor.userId]?.[0] || {}) as unknown as PresenceMember
          setCursors(current => ({
            ...current,
            [cursor.userId]: { ...cursor, displayName: member.displayName || 'Team member' },
          }))
        })
        .subscribe(async connectionState => {
          if (connectionState === 'SUBSCRIBED') {
            setConnected(true)
            await channel!.track({
              userId: user.id,
              displayName: user.displayName || user.email,
              status: 'online',
            })
          } else if (connectionState === 'CHANNEL_ERROR' || connectionState === 'TIMED_OUT' || connectionState === 'CLOSED') {
            setConnected(false)
          }
        })
    }).catch(() => setConnected(false))

    // Realtime authorizes the channel with the access token, which expires
    // (about an hour). Push every refreshed token to the open connection, and
    // refresh a few minutes before expiry so a long-lived tab keeps its
    // presence and live cursors instead of silently going read-only.
    const unsubscribe = onAccessTokenChange(next => {
      if (next && !disposed) void client.realtime.setAuth(next)
    })
    let timer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = () => {
      if (disposed) return
      const delay = Math.max(30_000, msUntilExpiry(getAccessToken()) - 5 * 60_000)
      timer = setTimeout(async () => {
        await tryRefreshSession()
        scheduleRefresh()
      }, Math.min(delay, 2_147_000_000))
    }
    scheduleRefresh()

    return () => {
      disposed = true
      unsubscribe()
      if (timer) clearTimeout(timer)
      channelRef.current = null
      if (channel) void client.removeChannel(channel)
      setConnected(false)
      setPresence([])
      setCursors({})
    }
  }, [room, workflowId, user?.id, user?.orgId, user?.displayName, user?.email])

  const broadcastCursor = useCallback((x: number, y: number) => {
    const now = Date.now()
    if (now - lastCursorAt.current < 60) return
    lastCursorAt.current = now
    const channel = channelRef.current
    if (!channel || !user?.id) return
    void channel.send({
      type: 'broadcast',
      event: 'cursor',
      payload: {
        userId: user.id,
        displayName: user.displayName || user.email,
        x: Math.max(0, Math.min(1, x)),
        y: Math.max(0, Math.min(1, y)),
      },
    })
  }, [user])

  const broadcastWorkflowNodePosition = useCallback((targetWorkflowId: string, nodeId: string, position: { x: number; y: number }, committed = false) => {
    const channel = channelRef.current
    if (!channel || !user?.id) return
    const now = Date.now()
    if (!committed && now - lastNodePositionAt.current < 60) return
    lastNodePositionAt.current = now
    void channel.send({
      type: 'broadcast',
      event: 'workflow-node-position',
      payload: { userId: user.id, workflowId: targetWorkflowId, nodeId, position, committed },
    })
  }, [user])

  const broadcastWorkflowSaved = useCallback((targetWorkflowId: string, version: number) => {
    const channel = channelRef.current
    if (!channel || !user?.id) return
    void channel.send({
      type: 'broadcast',
      event: 'workflow-saved',
      payload: { userId: user.id, workflowId: targetWorkflowId, version },
    })
  }, [user])

  return { connected, presence, cursors, broadcastCursor, broadcastWorkflowNodePosition, broadcastWorkflowSaved }
}
