'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DragEvent, PointerEvent } from 'react'
import { Building2, Circle, ExternalLink, Loader2, RefreshCw, Users, Wifi, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { useCanvasSocket } from '@/hooks/use-canvas-socket'

type Desk = {
  id: string; memberId: string; userId: string; memberName: string; role: string
  positionX: number; positionY: number; revision: number; assignedWorkflowId: string | null
}
type OfficeResponse = { office: { id: string; org_id: string; name: string }; desks: Desk[] }

export default function VirtualOfficePage() {
  const user = useAppStore(s => s.user)
  const workflows = useAppStore(s => s.workflows)
  const selectWorkflow = useAppStore(s => s.selectWorkflow)
  const navigate = useAppStore(s => s.navigate)
  const [office, setOffice] = useState<OfficeResponse['office'] | null>(null)
  const [desks, setDesks] = useState<Desk[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const result = await api.get<OfficeResponse>('/api/v1/virtual-office')
    if (!result.success || !result.data) throw new Error(result.success ? 'Empty office response' : result.error)
    setOffice(result.data.office)
    setDesks(result.data.desks)
  }, [])

  useEffect(() => {
    let active = true
    void refresh().catch(() => toast.error('Could not load the virtual office')).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [refresh])

  const onRemoteUpdate = useCallback(() => { void refresh().catch(() => {}) }, [refresh])
  const { connected, presence, cursors, status, changeStatus, broadcastCursor, broadcastDeskUpdate } =
    useCanvasSocket({ officeId: office?.id || null, onDeskUpdate: onRemoteUpdate })
  const presenceByUser = useMemo(() => new Map(presence.map(member => [member.userId, member])), [presence])
  const rows = Math.max(4, ...desks.map(desk => desk.positionY + 2))

  const updateDesk = useCallback(async (desk: Desk, x: number, y: number, workflowId = desk.assignedWorkflowId) => {
    setSaving(desk.id)
    try {
      const result = await api.patch(`/api/v1/virtual-office/desks/${encodeURIComponent(desk.id)}`, {
        expectedRevision: desk.revision, positionX: x, positionY: y, assignedWorkflowId: workflowId,
      })
      if (!result.success) throw new Error(result.error)
      await refresh()
      broadcastDeskUpdate()
    } catch (error) {
      await refresh().catch(() => {})
      toast.error(error instanceof Error ? error.message : 'Desk update failed')
    } finally { setSaving(null) }
  }, [broadcastDeskUpdate, refresh])

  const dropDesk = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const id = event.dataTransfer.getData('application/flowpilot-desk') || dragged
    const desk = desks.find(item => item.id === id)
    const grid = event.currentTarget
    const rect = grid.getBoundingClientRect()
    if (!desk || !grid.scrollWidth || !rect.height) return
    const x = Math.max(0, Math.min(11, Math.floor((event.clientX - rect.left + grid.scrollLeft) / grid.scrollWidth * 12)))
    const y = Math.max(0, Math.min(99, Math.floor((event.clientY - rect.top + grid.scrollTop) / 150)))
    void updateDesk(desk, x, y)
    setDragged(null)
  }

  const moveCursor = (event: PointerEvent<HTMLDivElement>) => {
    const grid = event.currentTarget
    const rect = grid.getBoundingClientRect()
    if (grid.scrollWidth && grid.scrollHeight) {
      broadcastCursor((event.clientX - rect.left + grid.scrollLeft) / grid.scrollWidth, (event.clientY - rect.top + grid.scrollTop) / grid.scrollHeight)
    }
  }

  const openWorkflow = (id: string | null) => {
    if (!id) return toast.message('Assign a workflow to this desk first')
    selectWorkflow(id)
    navigate('canvas')
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-slate-900 px-6 py-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-6 w-6 text-violet-300" />
          <div><h1 className="text-lg font-semibold">Virtual Office</h1><p className="text-xs text-slate-400">Shared team space · {desks.length} desks</p></div>
        </div>
        <div data-testid="office-connection-status" className="flex items-center gap-3 text-xs text-slate-400">
          {connected ? <Wifi className="h-4 w-4 text-emerald-400" /> : <WifiOff className="h-4 w-4 text-amber-400" />}
          {connected ? `${presence.length + 1} connected` : 'Connecting…'}
          <button onClick={() => void refresh().catch(() => toast.error('Refresh failed'))} aria-label="Refresh office" className="rounded-lg border border-white/10 p-2"><RefreshCw className="h-4 w-4" /></button>
          <button onClick={() => void changeStatus(status === 'online' ? 'busy' : 'online')} className="rounded-lg border border-white/10 px-3 py-2">Set {status === 'online' ? 'Busy' : 'Online'}</button>
        </div>
      </header>
      <main className="flex-1 overflow-auto p-6">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold">Team floor</h2><p className="mt-1 text-xs text-slate-500">Drag desks to move them. Changes are version-checked and shared live.</p></div>
          <span className="flex items-center gap-2 text-xs text-slate-500"><Users className="h-4 w-4" /> {presence.length + 1} online</span>
        </div>
        {loading ? <div className="flex min-h-72 items-center justify-center text-slate-400"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…</div> :
          desks.length === 0 ? <p className="rounded-xl border border-dashed border-white/15 p-12 text-center text-sm text-slate-400">No active team members found.</p> :
          <div data-testid="virtual-office-grid" className="relative grid min-h-[560px] gap-3 overflow-auto rounded-2xl border border-white/10 bg-slate-900/40 p-4"
            style={{ gridTemplateColumns: 'repeat(12,minmax(120px,1fr))', gridTemplateRows: `repeat(${rows},140px)` }}
            onDragOver={event => event.preventDefault()} onDrop={dropDesk} onPointerMove={moveCursor}>
            {desks.map(desk => {
              const member = presenceByUser.get(desk.userId)
              const self = desk.userId === user?.id
              return <article key={desk.id} draggable
                onDragStart={event => { event.dataTransfer.setData('application/flowpilot-desk', desk.id); setDragged(desk.id) }}
                onDragEnd={() => setDragged(null)}
                className={`flex min-w-0 flex-col rounded-xl border bg-slate-900 p-3 shadow-xl ${dragged === desk.id ? 'opacity-40' : 'border-white/10'}`}
                style={{ gridColumnStart: desk.positionX + 1, gridRowStart: desk.positionY + 1 }}>
                <div className="flex items-center gap-2">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-violet-700 text-xs font-bold">{desk.memberName.split(/\s+/).map(part => part[0]).join('').slice(0,2).toUpperCase()}</div>
                  <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{desk.memberName}</p><p data-testid="office-member-status" className="text-[10px] capitalize text-slate-500">{desk.role} · {member?.status || (self ? status : 'offline')}</p></div>
                  {saving === desk.id && <Loader2 className="h-3 w-3 animate-spin" />}
                </div>
                <label className="mb-1 mt-3 text-[10px] text-slate-500">Assigned workflow</label>
                <select value={desk.assignedWorkflowId || ''} onChange={event => void updateDesk(desk, desk.positionX, desk.positionY, event.target.value || null)}
                  className="w-full rounded-md border border-white/10 bg-slate-800 px-2 py-1.5 text-[10px] text-slate-200">
                  <option value="">No workflow</option>{workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}
                </select>
                <button onClick={() => openWorkflow(desk.assignedWorkflowId)} className="mt-2 flex items-center justify-center gap-1 rounded-md bg-violet-600/20 px-2 py-1.5 text-[10px] text-violet-200">Open workflow <ExternalLink className="h-3 w-3" /></button>
              </article>
            })}
            {Object.values(cursors).map(cursor => <div key={cursor.userId} className="pointer-events-none absolute z-20 text-[10px] text-cyan-200 drop-shadow"
              style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}><Circle className="mr-1 inline h-2 w-2 fill-cyan-400" />{cursor.displayName}</div>)}
          </div>}
      </main>
    </div>
  )
}
