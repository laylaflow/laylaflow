'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient, type RealtimeChannel } from '@supabase/supabase-js'
import { getAccessToken } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'

export type OfficePresence = {
  userId: string
  displayName: string
  status: 'online' | 'busy'
}

export type OfficeCursor = {
  userId: string
  displayName: string
  x: number
  y: number
}

type Options = {
  officeId: string | null
  workflowId?: string | null
  onDeskUpdate: () => void
  onWorkflowNodePosition?: (nodeId: string, position: { x: number; y: number }, committed: boolean) => void
}

export function useCanvasSocket({ officeId, workflowId, onDeskUpdate, onWorkflowNodePosition }: Options) {
  const user = useAppStore(state => state.user)
  const [connected, setConnected] = useState(false)
  const [presence, setPresence] = useState<OfficePresence[]>([])
  const [cursors, setCursors] = useState<Record<string, OfficeCursor>>({})
  const [status, setStatus] = useState<'online' | 'busy'>('online')
  const channelRef = useRef<RealtimeChannel | null>(null)
  const statusRef = useRef<'online' | 'busy'>('online')
  const lastCursorAt = useRef(0)
  const lastNodePositionAt = useRef(0)
  const refreshRef = useRef(onDeskUpdate)
  const nodePositionRef = useRef(onWorkflowNodePosition)

  useEffect(() => { refreshRef.current = onDeskUpdate }, [onDeskUpdate])
  useEffect(() => { nodePositionRef.current = onWorkflowNodePosition }, [onWorkflowNodePosition])
  useEffect(() => { statusRef.current = status }, [status])

  useEffect(() => {
    if (!officeId || !user?.id || !user.orgId) return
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
          const values = Object.values(channel!.presenceState()).flat() as unknown as OfficePresence[]
          const unique = new Map(values.filter(value => value.userId && value.userId !== user.id).map(value => [value.userId, value]))
          setPresence([...unique.values()])
          setCursors(current => Object.fromEntries(
            Object.entries(current).filter(([id]) => unique.has(id)),
          ))
        })
        .on('broadcast', { event: 'desk-updated' }, () => refreshRef.current())
        .on('broadcast', { event: 'workflow-node-position' }, ({ payload }) => {
          const update = payload as { userId?: string; workflowId?: string; nodeId?: string; position?: { x: number; y: number }; committed?: boolean }
          if (!workflowId || update.workflowId !== workflowId || !update.nodeId ||
              !Number.isFinite(update.position?.x) || !Number.isFinite(update.position?.y)) return
          const state = channel!.presenceState()
          if (!update.userId || !Object.prototype.hasOwnProperty.call(state, update.userId)) return
          nodePositionRef.current?.(update.nodeId, { x: update.position!.x, y: update.position!.y }, Boolean(update.committed))
        })
        .on('broadcast', { event: 'cursor' }, ({ payload }) => {
          const cursor = payload as OfficeCursor
          if (!cursor?.userId || cursor.userId === user.id) return
          const state = channel!.presenceState()
          if (!Object.prototype.hasOwnProperty.call(state, cursor.userId)) return
          const member = (state[cursor.userId]?.[0] || {}) as unknown as OfficePresence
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
              status: statusRef.current,
            })
          } else if (connectionState === 'CHANNEL_ERROR' || connectionState === 'TIMED_OUT' || connectionState === 'CLOSED') {
            setConnected(false)
          }
        })
    }).catch(() => setConnected(false))

    return () => {
      disposed = true
      channelRef.current = null
      if (channel) void client.removeChannel(channel)
      setConnected(false)
      setPresence([])
      setCursors({})
    }
  }, [officeId, workflowId, user?.id, user?.orgId, user?.displayName, user?.email])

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

  const broadcastDeskUpdate = useCallback(() => {
    const channel = channelRef.current
    if (!channel) return
    void channel.send({ type: 'broadcast', event: 'desk-updated', payload: { at: Date.now() } })
  }, [])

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

  const changeStatus = useCallback(async (next: 'online' | 'busy') => {
    setStatus(next)
    const channel = channelRef.current
    if (channel && user?.id) {
      await channel.track({
        userId: user.id,
        displayName: user.displayName || user.email,
        status: next,
      })
    }
  }, [user?.id, user?.displayName, user?.email])

  return { connected, presence, cursors, status, changeStatus, broadcastCursor, broadcastDeskUpdate, broadcastWorkflowNodePosition }
}
