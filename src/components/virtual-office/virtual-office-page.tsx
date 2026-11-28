'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Building2, Circle, GripVertical, Loader2, RefreshCw, Users, Wifi, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { useCanvasSocket } from '@/hooks/use-canvas-socket'
import { describeTrace } from '@/lib/agent-run-trace-view'
import { cellAfterKey, cellFromPoint, deskAtCell, isDeskMoveKey, parseTrackSizes, type OfficeCell } from '@/lib/virtual-office'
import { OfficeMiniMap } from './office-minimap'
import { AgentDeskCard } from './agent-desk-card'
import { ApprovalDeskBanner } from './approval-desk-banner'
import { OfficeActivityFeed } from './office-activity-feed'
import { HireAgentButton } from './hire-agent-button'
import { OfficeFloorPlan } from './office-floor-plan'
import { VirtualOffice3D } from './virtual-office-3d'
import { OfficeKpiStrip } from './office-kpi-strip'
import { liveActivity, type FlowNumbers, type LiveRun } from '@/lib/office-floor-plan'
import { OfficeWorkflowStudio, type OfficeWorkflowSummary } from './office-workflow-studio'
import { OfficeDualViewArea } from './office-dual-view'
import { OfficeWorkstationInspector } from './office-workstation-inspector'
import {
  OfficeWorkspaceSidebar, OfficeTriggersWorkspace, OfficeIntegrationsWorkspace,
  OfficeEmployeesWorkspace, OfficeActivityWorkspace, OfficeAssignedWorkPanel,
  OfficeDepartmentsPanel, type OfficeDepartment, type OfficeArea,
} from './office-workspaces'

type Desk = {
  id: string; memberId: string; userId: string; memberName: string; role: string
  positionX: number; positionY: number; revision: number; assignedWorkflowId: string | null
  departmentId: string | null; departmentName: string | null; departmentColor: string | null
}
type AgentDeskData = {
  id: string; agentRunId: string; parentRunId?: string | null; memberId: string; model: string; provider: string
  positionX: number; positionY: number; status: string; toolCalls: number
  totalTokens: number; childCount: number
  departmentId: string | null; departmentName: string | null; departmentColor: string | null
}
type OfficeResponse = {
  office: { id: string; org_id: string; name: string }
  desks: Desk[]
  departments: OfficeDepartment[]
  agentDesks?: AgentDeskData[]
  agentDesksUnavailable?: boolean
}
type AgentOrchestrationSummary = {
  runId: string; rootRunId: string; parentRunId: string | null; depth: number
  state: string; checkpointSeq: number; checkpointKind: string | null
  providerCallState: string; attempt: number; leaseExpiresAt: string | null
  lastErrorCode: string | null; createdAt: string; updatedAt: string
  finishedAt: string | null; canCancel: boolean
}
type AgentTreeNode = {
  runId: string; parentRunId: string | null; depth: number
  status: 'running' | 'completed' | 'failed' | 'refused'
  provider: string; model: string; toolCalls: number; totalTokens: number
  startedAt: string; finishedAt: string | null; childRunIds: string[]
  officeRoleId?: string | null; officeRoleName?: string | null
}
type AgentTree = {
  rootRunId: string; root: AgentTreeNode; children: AgentTreeNode[]
  summary: { totalAgents: number; running: number; completed: number; failed: number; totalToolCalls: number; totalTokens: number }
}
type AgentBoardTask = {
  seq: number; title: string; details: string | null
  status: 'todo' | 'in_progress' | 'done' | 'blocked'
  creatorRunId: string; ownerRunId: string | null; result: string | null
}
type AgentTaskBoard = {
  rootRunId: string; tasks: AgentBoardTask[]
  summary: { total: number; todo: number; inProgress: number; done: number; blocked: number }
}

type AgentRunHistoryAction = {
  id: string; tool_name: string; integration_id: string; operation: string
  status: 'running' | 'succeeded' | 'failed'; duration_ms: number | null; error_code: string | null
}
type AgentRunHistoryRecord = {
  id: string; provider: string; model: string; status: string; total_tokens: number | null
  error_code: string | null; trace?: unknown; actions: AgentRunHistoryAction[]
}

/** A desk being dragged with a mouse, finger or pen. */
type DragState = { deskId: string; pointerId: number; startX: number; startY: number; dx: number; dy: number; target: OfficeCell }

export default function VirtualOfficePage() {
  const user = useAppStore(s => s.user)
  const navigate = useAppStore(s => s.navigate)
  const [activeArea, setActiveArea] = useState<OfficeArea>('floor')
  const canManageOffice = user?.role === 'owner' || user?.role === 'admin'
  const [office, setOffice] = useState<OfficeResponse['office'] | null>(null)
  const [desks, setDesks] = useState<Desk[]>([])
  const [officeDepartments, setOfficeDepartments] = useState<OfficeDepartment[]>([])
  const [departmentFilterId, setDepartmentFilterId] = useState<string | null>(null)
  const [departmentSavingId, setDepartmentSavingId] = useState<string | null>(null)
  const [agentDesks, setAgentDesks] = useState<AgentDeskData[]>([])
  const [agentDesksUnavailable, setAgentDesksUnavailable] = useState(false)
  const [officeWorkflows, setOfficeWorkflows] = useState<OfficeWorkflowSummary[]>([])
  const [officeWorkflowsLoading, setOfficeWorkflowsLoading] = useState(true)
  const [officeWorkflowName, setOfficeWorkflowName] = useState('')
  const [officeWorkflowSaving, setOfficeWorkflowSaving] = useState(false)
  const [officeWorkflowError, setOfficeWorkflowError] = useState<string | null>(null)
  const [selectedOfficeWorkflowId, setSelectedOfficeWorkflowId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [agentRunning, setAgentRunning] = useState(false)
  const [approvalsRefresh, setApprovalsRefresh] = useState(0)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [floorView, setFloorView] = useState<'office' | 'arrange'>('office')
  const [sceneMode, setSceneMode] = useState<'3d' | 'plan'>('3d')
  const [, setFlowNumbers] = useState<FlowNumbers | null>(null)
  const [liveRuns, setLiveRuns] = useState<LiveRun[]>([])
  const [showDepartments, setShowDepartments] = useState(false)
  const [selectedAgentDeskId, setSelectedAgentDeskId] = useState<string | null>(null)
  const selectedAgentDesk = selectedAgentDeskId ? agentDesks.find(desk => desk.id === selectedAgentDeskId) ?? null : null
  const [selectedHumanDeskId, setSelectedHumanDeskId] = useState<string | null>(null)
  const selectedHumanDesk = selectedHumanDeskId ? desks.find(desk => desk.id === selectedHumanDeskId) ?? null : null
  const selectedOfficeWorkflow = selectedOfficeWorkflowId ? officeWorkflows.find(item => item.id === selectedOfficeWorkflowId) ?? null : null
  const [dualWorkflowId, setDualWorkflowId] = useState<string | null>(null)
  const [officeApprovalCount, setOfficeApprovalCount] = useState(0)
  const floorActivity = useMemo(() => liveActivity(liveRuns, officeWorkflows, desks), [liveRuns, officeWorkflows, desks])

  // Pending office workflow approvals for the sidebar badge (owners/admins only).
  useEffect(() => {
    if (!canManageOffice) return
    let active = true
    const load = async () => {
      try {
        const result = await api.get<{ items: unknown[] }>('/api/v1/virtual-office/runtime-approvals?limit=100')
        if (active && result.success && result.data) setOfficeApprovalCount(result.data.items?.length || 0)
      } catch { /* badge is best-effort */ }
    }
    void load()
    const timer = window.setInterval(() => { if (active) void load() }, 30000)
    return () => { active = false; window.clearInterval(timer) }
  }, [canManageOffice])
  const floorDesks = useMemo(() => departmentFilterId ? desks.filter(desk => desk.departmentId === departmentFilterId) : desks, [desks, departmentFilterId])
  const floorAgentDesks = useMemo(() => departmentFilterId ? agentDesks.filter(desk => desk.departmentId === departmentFilterId) : agentDesks, [agentDesks, departmentFilterId])

  useEffect(() => {
    if (departmentFilterId && !officeDepartments.some(department => department.id === departmentFilterId && department.status === 'active')) {
      setDepartmentFilterId(null)
    }
  }, [departmentFilterId, officeDepartments])

  useEffect(() => {
    if (!departmentFilterId) return
    if (selectedHumanDeskId && !floorDesks.some(desk => desk.id === selectedHumanDeskId)) setSelectedHumanDeskId(null)
    if (selectedAgentDeskId && !floorAgentDesks.some(desk => desk.id === selectedAgentDeskId)) setSelectedAgentDeskId(null)
  }, [departmentFilterId, floorDesks, floorAgentDesks, selectedHumanDeskId, selectedAgentDeskId])

  // A remote delete or a completed agent disappearing from the office must
  // not leave a dead inspector selection that can unexpectedly reopen later.
  useEffect(() => {
    if (selectedHumanDeskId && !desks.some(desk => desk.id === selectedHumanDeskId)) {
      setSelectedHumanDeskId(null)
    }
    if (selectedAgentDeskId && !agentDesks.some(desk => desk.id === selectedAgentDeskId)) {
      setSelectedAgentDeskId(null)
    }
  }, [desks, agentDesks, selectedHumanDeskId, selectedAgentDeskId])

  const [agentOrchestration, setAgentOrchestration] = useState<AgentOrchestrationSummary[]>([])
  const [agentOrchestrationLoading, setAgentOrchestrationLoading] = useState(false)
  const [agentOrchestrationError, setAgentOrchestrationError] = useState<string | null>(null)
  const [agentTree, setAgentTree] = useState<AgentTree | null>(null)
  const [agentTaskBoard, setAgentTaskBoard] = useState<AgentTaskBoard | null>(null)
  const [agentRunHistory, setAgentRunHistory] = useState<AgentRunHistoryRecord | null>(null)
  const [agentRunHistoryLoading, setAgentRunHistoryLoading] = useState(false)
  const [agentRunHistoryError, setAgentRunHistoryError] = useState<string | null>(null)
  const [agentTreeError, setAgentTreeError] = useState<string | null>(null)
  const [cancellingAgentRunId, setCancellingAgentRunId] = useState<string | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const agentRefreshGeneration = useRef(0)

  const refresh = useCallback(async () => {
    const result = await api.get<OfficeResponse>('/api/v1/virtual-office')
    if (!result.success || !result.data) throw new Error(result.success ? 'Empty office response' : result.error)
    setOffice(result.data.office)
    setDesks(result.data.desks)
    setOfficeDepartments(result.data.departments || [])
    setAgentDesks(result.data.agentDesks || [])
    setAgentDesksUnavailable(Boolean(result.data.agentDesksUnavailable))
  }, [])

  useEffect(() => {
    let active = true
    void refresh().catch(() => toast.error('Could not load the virtual office')).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [refresh])

  const assignDeskDepartment = useCallback(async (desk: Desk, departmentId: string | null) => {
    if (!canManageOffice || departmentSavingId) return
    setDepartmentSavingId(desk.id)
    try {
      const result = await api.patch<{ id: string; departmentId: string | null; revision: number }>(
        `/api/v1/virtual-office/desks/${encodeURIComponent(desk.id)}/department`,
        { expectedRevision: desk.revision, departmentId },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Department assignment was not confirmed' : result.error)
      toast.success(departmentId ? 'Desk moved to department' : 'Desk removed from department')
      await refresh()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not assign desk department')
      await refresh().catch(() => undefined)
    } finally { setDepartmentSavingId(null) }
  }, [canManageOffice, departmentSavingId, refresh])

  const refreshOfficeWorkflows = useCallback(async () => {
    const result = await api.get<{ items: OfficeWorkflowSummary[] }>('/api/v1/virtual-office/workflows?limit=100')
    if (!result.success || !result.data) throw new Error(result.success ? 'Empty office workflow response' : result.error)
    setOfficeWorkflows(result.data.items)
  }, [])

  useEffect(() => {
    let active = true
    void refreshOfficeWorkflows()
      .catch(error => { if (active) setOfficeWorkflowError(error instanceof Error ? error.message : 'Could not load office workflows') })
      .finally(() => { if (active) setOfficeWorkflowsLoading(false) })
    return () => { active = false }
  }, [refreshOfficeWorkflows])

  const createOfficeWorkflow = useCallback(async () => {
    const name = officeWorkflowName.trim()
    if (!name || officeWorkflowSaving) return
    setOfficeWorkflowSaving(true)
    setOfficeWorkflowError(null)
    try {
      const result = await api.post<OfficeWorkflowSummary>('/api/v1/virtual-office/workflows', {
        name, description: '',
        definition: {
          nodes: [
            { id: 'office-manual-trigger', type: 'manual_trigger', label: 'Manual trigger', config: {} },
            { id: 'office-output', type: 'output', label: 'Office result', config: {} },
          ],
          edges: [{ id: 'office-start-to-output', source: 'office-manual-trigger', target: 'office-output' }],
        },
      })
      if (!result.success || !result.data) throw new Error(result.success ? 'Office workflow was not returned' : result.error)
      setOfficeWorkflows(current => [result.data!, ...current.filter(item => item.id !== result.data!.id)])
      setSelectedOfficeWorkflowId(result.data.id)
      setOfficeWorkflowName('')
      toast.success('Office workflow created')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not create office workflow'
      setOfficeWorkflowError(message)
      toast.error(message)
    } finally { setOfficeWorkflowSaving(false) }
  }, [officeWorkflowName, officeWorkflowSaving])

  // While a hired agent is working (or any agent desk is active) keep the floor fresh without waiting for a broadcast.
  const hasActiveAgent = agentRunning || agentDesks.some(d => d.status === 'active')
  useEffect(() => {
    if (!hasActiveAgent) return
    const timer = setInterval(() => void refresh().catch(() => {}), 3000)
    return () => clearInterval(timer)
  }, [hasActiveAgent, refresh])
  const onAgentRunState = useCallback((running: boolean) => {
    setAgentRunning(running)
    if (!running) { void refresh().catch(() => {}); setApprovalsRefresh(n => n + 1) }
  }, [refresh])

  const onRemoteUpdate = useCallback(() => { void refresh().catch(() => {}) }, [refresh])

  const refreshAgentOrchestration = useCallback(async () => {
    const runId = selectedAgentDesk?.agentRunId
    if (!runId) {
      // Invalidate any in-flight response before clearing the inspector state.
      // This also prevents a closed/switched inspector from leaving its loading
      // indicators active after the previous request is discarded.
      agentRefreshGeneration.current += 1
      setAgentOrchestration([])
      setAgentOrchestrationLoading(false)
      setAgentOrchestrationError(null)
      setAgentTree(null)
      setAgentTreeError(null)
      setAgentTaskBoard(null)
      setAgentRunHistory(null)
      setAgentRunHistoryLoading(false)
      setAgentRunHistoryError(null)
      return
    }
    const generation = ++agentRefreshGeneration.current
    setAgentOrchestrationLoading(true)
    setAgentOrchestrationError(null)
    setAgentTreeError(null)
    setAgentRunHistoryLoading(true)
    setAgentRunHistoryError(null)
    const [orchestrationResult, treeResult, boardResult, historyResult] = await Promise.allSettled([
      api.get<AgentOrchestrationSummary[]>('/api/v1/ai/agent/orchestration'),
      api.get<AgentTree>(`/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}/tree`),
      api.get<AgentTaskBoard>(`/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}/board`),
      api.get<AgentRunHistoryRecord[]>('/api/v1/ai/agent/runs'),
    ])
    if (generation !== agentRefreshGeneration.current) return
    if (orchestrationResult.status === 'fulfilled' && orchestrationResult.value.success) {
      setAgentOrchestration((orchestrationResult.value.data || []).filter(node => node.rootRunId === runId || node.runId === runId))
      setAgentOrchestrationError(null)
    } else {
      setAgentOrchestration([])
      setAgentOrchestrationError(orchestrationResult.status === 'rejected' ? 'Execution controls are unavailable to this account.' : orchestrationResult.value.success ? null : orchestrationResult.value.error)
    }
    if (treeResult.status === 'fulfilled' && treeResult.value.success && treeResult.value.data) {
      setAgentTree(treeResult.value.data)
      setAgentTreeError(null)
    } else {
      setAgentTree(null)
      setAgentTreeError('The delegation tree is not available for this run.')
    }
    if (boardResult.status === 'fulfilled' && boardResult.value.success && boardResult.value.data) {
      setAgentTaskBoard(boardResult.value.data)
    } else {
      setAgentTaskBoard(null)
    }
    if (historyResult.status === 'fulfilled' && historyResult.value.success && historyResult.value.data) {
      const matchingRun = historyResult.value.data.find(run => run.id === runId)
      setAgentRunHistory(matchingRun || null)
      setAgentRunHistoryError(null)
    } else {
      setAgentRunHistory(null)
      setAgentRunHistoryError('Provider and tool history could not be loaded.')
    }
    setAgentRunHistoryLoading(false)
    setAgentOrchestrationLoading(false)
  }, [selectedAgentDesk?.agentRunId])

  const cancelAgentOrchestration = useCallback(async (runId: string) => {
    if (cancellingAgentRunId) return
    setCancellingAgentRunId(runId)
    try {
      const result = await api.delete<{ runId: string; cancellationRequested: boolean }>(`/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}`)
      if (!result.success) throw new Error(result.error)
      toast.success('Cancellation requested')
      await refreshAgentOrchestration()
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not cancel this execution')
    } finally {
      setCancellingAgentRunId(null)
    }
  }, [cancellingAgentRunId, refresh, refreshAgentOrchestration])
  const { connected, presence, cursors, status, changeStatus, broadcastCursor, broadcastDeskUpdate } =
    useCanvasSocket({ officeId: office?.id || null, onDeskUpdate: onRemoteUpdate })
  useEffect(() => {
    if (!selectedAgentDesk?.agentRunId) {
      // Clear synchronously on selection close; the callback also fences
      // responses from the previously selected run.
      void refreshAgentOrchestration()
      return
    }
    void refreshAgentOrchestration()
    const timer = window.setInterval(() => void refreshAgentOrchestration(), selectedAgentDesk.status === 'active' ? 5000 : 15000)
    return () => { window.clearInterval(timer); agentRefreshGeneration.current += 1 }
  }, [selectedAgentDesk?.agentRunId, selectedAgentDesk?.status, refreshAgentOrchestration])

  const presenceByUser = useMemo(() => new Map(presence.map(member => [member.userId, member])), [presence])
  const selectedHumanPresence = selectedHumanDesk ? (presenceByUser.get(selectedHumanDesk.userId)?.status || (selectedHumanDesk.userId === user?.id ? status : 'offline')) : 'offline'
  const rows = Math.max(4, ...desks.map(desk => desk.positionY + 2), ...agentDesks.map(desk => desk.positionY + 2))

  // The server only lets owners, admins and a desk's own member move it, so
  // only offer the move handle (and the workflow picker) where that will work.
  const canEdit = useCallback((desk: Desk) => user?.role === 'owner' || user?.role === 'admin' || desk.userId === user?.id, [user])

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

  /**
   * Move a desk to a cell. A taken cell is refused here with the occupant's
   * name; the server remains the authority if another session takes it first.
   */
  const moveDesk = useCallback((desk: Desk, target: OfficeCell) => {
    if (target.x === desk.positionX && target.y === desk.positionY) return
    const occupant = deskAtCell(desks, target, desk.id)
    if (occupant) {
      toast.error(`That spot is taken by ${occupant.memberName}`, { description: 'Choose an empty spot.' })
      return
    }
    if (deskAtCell(agentDesks, target)) {
      toast.error('That spot is taken by an agent desk', { description: 'Choose an empty spot.' })
      return
    }
    void updateDesk(desk, target.x, target.y)
  }, [desks, agentDesks, updateDesk])

  /** The grid cell under a screen point, from the browser's real layout. */
  const cellAtPoint = useCallback((clientX: number, clientY: number): OfficeCell | null => {
    const grid = gridRef.current
    if (!grid) return null
    const style = getComputedStyle(grid)
    const columnTracks = parseTrackSizes(style.gridTemplateColumns)
    const rowTracks = parseTrackSizes(style.gridTemplateRows)
    if (columnTracks.length === 0 || rowTracks.length === 0) return null
    const rect = grid.getBoundingClientRect()
    return cellFromPoint(
      {
        x: clientX - rect.left - grid.clientLeft + grid.scrollLeft - (Number.parseFloat(style.paddingLeft) || 0),
        y: clientY - rect.top - grid.clientTop + grid.scrollTop - (Number.parseFloat(style.paddingTop) || 0),
      },
      { columnTracks, rowTracks, columnGap: Number.parseFloat(style.columnGap) || 0, rowGap: Number.parseFloat(style.rowGap) || 0 },
    )
  }, [])

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, desk: Desk) => {
    if (event.button !== 0 || saving || !canEdit(desk)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({
      deskId: desk.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0,
      target: { x: desk.positionX, y: desk.positionY },
    })
  }

  const continueDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    const target = cellAtPoint(event.clientX, event.clientY) ?? drag.target
    setDrag({ ...drag, dx: event.clientX - drag.startX, dy: event.clientY - drag.startY, target })
  }

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, desk: Desk) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    const target = cellAtPoint(event.clientX, event.clientY) ?? drag.target
    setDrag(null)
    moveDesk(desk, target)
  }

  const handleKeys = (event: KeyboardEvent<HTMLButtonElement>, desk: Desk) => {
    if (event.key === 'Escape' && drag) { setDrag(null); return }
    if (!isDeskMoveKey(event.key) || saving || !canEdit(desk)) return
    event.preventDefault()
    moveDesk(desk, cellAfterKey({ x: desk.positionX, y: desk.positionY }, event.key, rows - 1))
  }

  const moveCursor = (event: PointerEvent<HTMLDivElement>) => {
    const grid = event.currentTarget
    const rect = grid.getBoundingClientRect()
    if (grid.scrollWidth && grid.scrollHeight) {
      broadcastCursor((event.clientX - rect.left + grid.scrollLeft) / grid.scrollWidth, (event.clientY - rect.top + grid.scrollTop) / grid.scrollHeight)
    }
  }

  /** Mini-map click: bring that desk into view on the floor. */
  const showDesk = useCallback((deskId: string) => {
    const target = gridRef.current?.querySelector<HTMLElement>(`[data-desk-id="${CSS.escape(deskId)}"]`)
    target?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' })
  }, [])

  const draggedDesk = drag ? desks.find(desk => desk.id === drag.deskId) : undefined
  const targetOccupant = drag && draggedDesk ? (deskAtCell(desks, drag.target, draggedDesk.id) ?? deskAtCell(agentDesks, drag.target)) : undefined
  const targetMoved = Boolean(drag && draggedDesk && (drag.target.x !== draggedDesk.positionX || drag.target.y !== draggedDesk.positionY))

  const activeAgentCount = agentDesks.filter(d => d.status === 'active').length
  const agentTraceView = agentRunHistory ? describeTrace(agentRunHistory.trace) : null

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-slate-900 px-6 py-4">
        <div className="flex items-center gap-3">
          <Building2 className="h-6 w-6 text-violet-300" />
          <div>
            <h1 className="text-lg font-semibold">Virtual Office</h1>
            <p className="text-xs text-slate-400">
              Shared team space · {desks.length} {desks.length === 1 ? 'desk' : 'desks'}
              {activeAgentCount > 0 && <span className="text-emerald-400"> · {activeAgentCount} agent{activeAgentCount === 1 ? '' : 's'} active</span>}
            </p>
          </div>
        </div>
        <div data-testid="office-connection-status" className="flex items-center gap-3 text-xs text-slate-400">
          {connected ? <Wifi className="h-4 w-4 text-emerald-400" /> : <WifiOff className="h-4 w-4 text-amber-400" />}
          {connected ? `${presence.length + 1} connected` : 'Connecting…'}
          <button onClick={() => void refresh().catch(() => toast.error('Refresh failed'))} aria-label="Refresh office" className="rounded-lg border border-white/10 p-2"><RefreshCw className="h-4 w-4" /></button>
          <button onClick={() => void changeStatus(status === 'online' ? 'busy' : 'online')} className="rounded-lg border border-white/10 px-3 py-2">Set {status === 'online' ? 'Busy' : 'Online'}</button>
          <HireAgentButton onRunStateChange={onAgentRunState} />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <OfficeWorkspaceSidebar
          active={activeArea}
          onSelect={setActiveArea}
          counts={{
            workflows: officeWorkflows.length,
            triggers: officeWorkflows.reduce((total, workflow) => total + workflow.definition.nodes.filter(node => ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger', 'rss_trigger'].includes(node.type)).length, 0),
            agents: agentDesks.length,
            running: activeAgentCount,
            approvals: officeApprovalCount,
          }}
        />
        <main className="min-w-0 flex-1 overflow-auto p-4 lg:p-6">
          {activeArea === 'floor' && <>

        <ApprovalDeskBanner refreshToken={approvalsRefresh} />
        <OfficeKpiStrip activeAgents={agentDesks.filter(desk => desk.status === 'active').length} onStats={setFlowNumbers} onRuns={setLiveRuns} />
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by department">
          <button type="button" onClick={() => setDepartmentFilterId(null)} aria-pressed={departmentFilterId === null} className={departmentFilterId === null ? 'rounded-full bg-violet-500 px-3 py-1 text-[10px] font-medium text-white' : 'rounded-full border border-white/10 px-3 py-1 text-[10px] text-slate-400'}>All departments</button>
          {officeDepartments.filter(department => department.status === 'active').map(department => <button key={department.id} type="button" onClick={() => setDepartmentFilterId(department.id)} aria-pressed={departmentFilterId === department.id} className={departmentFilterId === department.id ? 'rounded-full px-3 py-1 text-[10px] font-medium text-slate-950' : 'rounded-full border border-white/10 px-3 py-1 text-[10px] text-slate-300'} style={departmentFilterId === department.id ? { background: department.color } : undefined}>{department.name}</button>)}
          <button type="button" onClick={() => setShowDepartments(value => !value)} aria-expanded={showDepartments} className="ml-auto text-[10px] font-semibold text-violet-300">{showDepartments ? 'Hide' : 'Manage'} departments</button>
        </div>
        {showDepartments && <div className="mb-4">
        <OfficeDepartmentsPanel
          departments={officeDepartments}
          desks={desks}
          agentDesks={agentDesks}
          canManage={canManageOffice}
          selectedDepartmentId={departmentFilterId}
          onSelectDepartment={setDepartmentFilterId}
          onChanged={refresh}
        />
        </div>}
        {agentDesksUnavailable && <p role="status" className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">Live agent desks could not be loaded. Running agents may be missing from the floor; reload to try again.</p>}
        
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-sm font-semibold">Team floor</h2><p className="mt-1 text-xs text-slate-500">{floorView === 'office' ? 'Select a desk on the floor plan to open its live workspace.' : 'Drag a desk by its handle, or focus the handle and use the arrow keys to arrange the floor.'}</p></div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-white/10 bg-slate-900 p-1" role="group" aria-label="Office view">
              <button type="button" onClick={() => { setFloorView('office'); setSceneMode('3d') }} aria-pressed={floorView === 'office' && sceneMode === '3d'} className={floorView === 'office' && sceneMode === '3d' ? 'rounded-md bg-violet-500 px-3 py-1.5 text-[10px] font-medium text-white' : 'rounded-md px-3 py-1.5 text-[10px] font-medium text-slate-400'}>3D office</button>
              <button type="button" onClick={() => { setFloorView('office'); setSceneMode('plan') }} aria-pressed={floorView === 'office' && sceneMode === 'plan'} className={floorView === 'office' && sceneMode === 'plan' ? 'rounded-md bg-violet-500 px-3 py-1.5 text-[10px] font-medium text-white' : 'rounded-md px-3 py-1.5 text-[10px] font-medium text-slate-400'}>Blueprint</button>
              <button type="button" onClick={() => setFloorView('arrange')} aria-pressed={floorView === 'arrange'} className={floorView === 'arrange' ? 'rounded-md bg-violet-500 px-3 py-1.5 text-[10px] font-medium text-white' : 'rounded-md px-3 py-1.5 text-[10px] font-medium text-slate-400'}>Arrange desks</button>
            </div>
            <span className="flex items-center gap-2 text-xs text-slate-500"><Users className="h-4 w-4" /> {presence.length + 1} online</span>
          </div>
        </div>
        {loading ? <div className="flex min-h-72 items-center justify-center text-slate-400"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…</div> :
          floorView === 'office' ? <div className={(selectedAgentDesk || selectedHumanDesk) ? 'grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]' : 'block'}>
            {sceneMode === '3d' ? <VirtualOffice3D desks={floorDesks.map(desk => ({ ...desk, presence: presenceByUser.get(desk.userId)?.status || (desk.userId === user?.id ? status : 'offline') }))} agentDesks={floorAgentDesks} departments={officeDepartments} activity={floorActivity} onOpenStation={station => setActiveArea(station === 'approvals' ? 'activity' : station)} selectedDeskId={selectedHumanDeskId ?? selectedAgentDeskId} onSelectHuman={desk => { setSelectedAgentDeskId(null); setSelectedHumanDeskId(desk.id) }} onSelectAgent={desk => { setSelectedHumanDeskId(null); setSelectedAgentDeskId(desk.id) }} /> : <OfficeFloorPlan desks={floorDesks.map(desk => ({ ...desk, presence: presenceByUser.get(desk.userId)?.status || (desk.userId === user?.id ? status : 'offline') }))} agentDesks={floorAgentDesks} departments={officeDepartments} activity={floorActivity} onOpenStation={station => setActiveArea(station === 'approvals' ? 'activity' : station)} selectedDeskId={selectedHumanDeskId ?? selectedAgentDeskId} onSelectHuman={desk => { setSelectedAgentDeskId(null); setSelectedHumanDeskId(desk.id) }} onSelectAgent={desk => { setSelectedHumanDeskId(null); setSelectedAgentDeskId(desk.id) }} />}
            {selectedHumanDesk && <OfficeWorkstationInspector
              key={selectedHumanDesk.id}
              workstationId={selectedHumanDesk.id}
              eyebrow="Team workstation"
              title={selectedHumanDesk.memberName}
              subtitle={selectedHumanDesk.role}
              tone="cyan"
              onClose={() => setSelectedHumanDeskId(null)}
              panels={{
                overview: <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-lg border border-white/10 bg-black/20 px-3 py-3">
                    <span className="text-[10px] text-slate-400">Presence</span>
                    <span className="flex items-center gap-2 text-[10px] capitalize text-slate-200"><span className={`h-2 w-2 rounded-full ${selectedHumanPresence === 'online' ? 'bg-emerald-400' : selectedHumanPresence === 'busy' ? 'bg-amber-400' : 'bg-slate-500'}`}/>{selectedHumanPresence}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedHumanDesk.positionX + 1},{selectedHumanDesk.positionY + 1}</p><p className="text-[9px] text-slate-500">Desk position</p></div>
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedHumanDesk.revision}</p><p className="text-[9px] text-slate-500">Desk revision</p></div>
                  </div>
                  <label className="block rounded-lg border border-white/10 bg-black/20 p-3 text-[10px] text-slate-400">Department
                    <select value={selectedHumanDesk.departmentId || ''} disabled={!canManageOffice || departmentSavingId === selectedHumanDesk.id} onChange={event => void assignDeskDepartment(selectedHumanDesk, event.target.value || null)} className="mt-2 w-full rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-[10px] text-white disabled:opacity-50">
                      <option value="">Unassigned</option>
                      {officeDepartments.filter(department => department.status === 'active').map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
                    </select>
                    {departmentSavingId === selectedHumanDesk.id && <span className="mt-1 block text-[8px] text-violet-300">Saving department…</span>}
                    {!canManageOffice && <span className="mt-1 block text-[8px] text-slate-600">Only office managers can change department assignments.</span>}
                  </label>
                  <p className="rounded-lg border border-cyan-300/10 bg-cyan-300/5 p-3 text-[10px] leading-4 text-slate-300">This workstation is part of the shared LaylaFlow headquarters. Presence is synchronized across the office.</p>
                </div>,
                'assigned-work': <div className="space-y-3">
                  {(canManageOffice || selectedHumanDesk.userId === user?.id)
                    ? <OfficeAssignedWorkPanel assigneeUserId={selectedHumanDesk.userId} workflowId={selectedHumanDesk.assignedWorkflowId} canManage={canManageOffice}/>
                    : <p className="rounded-lg border border-dashed border-white/10 p-3 text-[10px] leading-4 text-slate-500">Assigned tasks are private to the assignee and office managers.</p>}
                  {selectedHumanDesk.assignedWorkflowId ? (() => {
                    const assigned = officeWorkflows.find(workflow => workflow.id === selectedHumanDesk.assignedWorkflowId)
                    return assigned ? <div className="rounded-lg border border-violet-300/15 bg-violet-300/5 p-3">
                      <p className="text-[9px] uppercase tracking-[.14em] text-violet-200">Assigned Office workflow</p>
                      <p className="mt-1 text-xs font-semibold text-white">{assigned.name}</p>
                      <p className="mt-1 text-[9px] text-slate-500">Version {assigned.version} · {assigned.definition.nodes.length} nodes · {assigned.status}</p>
                      <button type="button" onClick={() => { setSelectedOfficeWorkflowId(assigned.id); setActiveArea('studio') }} className="mt-3 rounded-md border border-violet-300/20 px-2.5 py-1.5 text-[9px] font-semibold text-violet-100">Open assigned workflow</button>
                    </div> : <p className="text-[10px] text-amber-200">The assigned workflow is not in the current office inventory. Refresh the Office Floor to reload its assignment.</p>
                  })() : <p className="rounded-lg border border-dashed border-white/10 p-4 text-[10px] text-slate-500">No Office workflow is assigned to this workstation yet.</p>}
                  <button type="button" onClick={() => setActiveArea('studio')} className="text-[10px] font-semibold text-violet-300">Browse Office workflows →</button>
                </div>,
                workflows: <div className="space-y-2">
                  {officeWorkflows.length === 0 ? <p className="text-[10px] text-slate-500">No Office workflows have been created.</p> : officeWorkflows.map(workflow => <button key={workflow.id} type="button" onClick={() => { setSelectedOfficeWorkflowId(workflow.id); setActiveArea('studio') }} className="block w-full rounded-lg border border-white/5 bg-black/20 p-3 text-left hover:border-violet-300/20">
                    <div className="flex items-center justify-between gap-2"><span className="text-[10px] font-semibold text-white">{workflow.name}</span><span className="text-[8px] capitalize text-slate-500">{workflow.status}</span></div>
                    <p className="mt-1 text-[9px] text-slate-500">v{workflow.version} · {workflow.definition.nodes.length} nodes · {workflow.definition.edges.length} connections</p>
                  </button>)}
                </div>,
                triggers: <div className="space-y-2">
                  {(() => {
                    const assigned = officeWorkflows.find(workflow => workflow.id === selectedHumanDesk.assignedWorkflowId)
                    const nodes = (assigned ? [assigned] : officeWorkflows).flatMap(workflow => workflow.definition.nodes.filter(node => ['manual_trigger', 'schedule_trigger', 'webhook_trigger', 'event_trigger'].includes(node.type)).map(node => ({ workflow, node })))
                    return nodes.length === 0 ? <p className="text-[10px] text-slate-500">No trigger nodes are configured in the assigned workflow.</p> : nodes.map(({workflow,node}) => <div key={workflow.id + ':' + node.id} className="rounded-lg bg-black/20 p-2.5">
                      <p className="text-[10px] font-semibold text-slate-200">{node.label}</p><p className="mt-1 text-[9px] text-slate-500">{node.type.replaceAll('_',' ')} · {workflow.name}</p>
                    </div>)
                  })()}
                  <button type="button" onClick={() => setActiveArea('triggers')} className="text-[10px] font-semibold text-violet-300">Open trigger management →</button>
                </div>,
                integrations: <div className="space-y-2">
                  {(() => {
                    const assigned = officeWorkflows.find(workflow => workflow.id === selectedHumanDesk.assignedWorkflowId)
                    const nodes = (assigned ? [assigned] : officeWorkflows).flatMap(workflow => workflow.definition.nodes.filter(node => node.type === 'http_request').map(node => ({workflow,node})))
                    return nodes.length === 0 ? <p className="text-[10px] text-slate-500">No HTTP Request nodes are configured in the assigned workflow.</p> : nodes.map(({workflow,node}) => <div key={workflow.id + ':' + node.id} className="rounded-lg bg-black/20 p-2.5">
                      <p className="text-[10px] font-semibold text-slate-200">{node.label}</p><p className="mt-1 break-all font-mono text-[9px] text-cyan-200">{String(node.config.method || 'GET').toUpperCase()} · {String(node.config.url || 'URL not configured')}</p>
                      <button type="button" onClick={() => { setSelectedOfficeWorkflowId(workflow.id); setActiveArea('studio') }} className="mt-2 text-[9px] text-violet-300">Configure node →</button>
                    </div>)
                  })()}
                  <button type="button" onClick={() => setActiveArea('integrations')} className="text-[10px] font-semibold text-violet-300">Open HTTP & integrations →</button>
                </div>,
                'ai-employee': <div className="space-y-3">
                  <p className="text-[10px] leading-4 text-slate-400">AI employee roles are organization-level specialists. Hire one to run a task at its own AI workstation, with the configured tool permission policy and approval boundaries.</p>
                  <HireAgentButton onRunStateChange={onAgentRunState}/>
                  <button type="button" onClick={() => setActiveArea('employees')} className="block text-[10px] font-semibold text-violet-300">Manage AI employees →</button>
                </div>,
                'execution-history': <div className="space-y-3">
                  <p className="text-[10px] leading-4 text-slate-400">Workflow runs, node checkpoints, notifications and outcomes are recorded in Office Activity. A human workstation does not own executions directly; its assigned workflow provides the execution scope.</p>
                  <button type="button" onClick={() => setActiveArea('activity')} className="rounded-lg border border-violet-300/20 bg-violet-300/5 px-3 py-2 text-[10px] font-semibold text-violet-100">Open Office Activity</button>
                </div>,
              }}
            />}
            {selectedAgentDesk && <OfficeWorkstationInspector
              key={selectedAgentDesk.id}
              workstationId={selectedAgentDesk.id}
              eyebrow="AI workstation"
              title={selectedAgentDesk.model || 'AI Employee'}
              subtitle={`${selectedAgentDesk.provider || 'Provider not recorded'} · ${selectedAgentDesk.status}`}
              onClose={() => setSelectedAgentDeskId(null)}
              panels={{
                overview: <div className="space-y-3">
                  <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2.5">
                    <span className={`h-2 w-2 rounded-full ${selectedAgentDesk.status === 'active' ? 'bg-emerald-400' : selectedAgentDesk.status === 'failed' ? 'bg-rose-400' : 'bg-slate-400'}`}/>
                    <span className="text-[10px] capitalize text-slate-200">{selectedAgentDesk.status}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedAgentDesk.toolCalls}</p><p className="text-[9px] text-slate-500">Tool calls</p></div>
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedAgentDesk.totalTokens.toLocaleString()}</p><p className="text-[9px] text-slate-500">Tokens</p></div>
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedAgentDesk.childCount}</p><p className="text-[9px] text-slate-500">Child agents</p></div>
                    <div className="rounded-lg bg-white/5 p-3"><p className="text-lg font-semibold text-white">{selectedAgentDesk.positionX + 1},{selectedAgentDesk.positionY + 1}</p><p className="text-[9px] text-slate-500">Desk position</p></div>
                  </div>
                  <div className="rounded-lg bg-white/5 p-3"><p className="text-[9px] text-slate-500">Department</p><p className="mt-1 text-[10px] font-semibold text-white">{selectedAgentDesk.departmentName || 'Unassigned'}</p><p className="mt-1 text-[8px] text-slate-600">Inherited from the member who launched this AI run.</p></div>
                  <p className="break-all rounded-lg bg-black/20 p-2 font-mono text-[9px] text-slate-500">Run {selectedAgentDesk.agentRunId}</p>
                </div>,
                'assigned-work': <div className="space-y-2">
                  <div className="flex items-center justify-between"><p className="text-[10px] font-semibold text-slate-200">Shared task board</p><span className="text-[9px] text-slate-500">{agentTaskBoard ? `${agentTaskBoard.summary.done}/${agentTaskBoard.summary.total} done` : '—'}</span></div>
                  {agentTaskBoard?.tasks.length ? <>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Shared task completion" aria-valuemin={0} aria-valuemax={agentTaskBoard.summary.total} aria-valuenow={agentTaskBoard.summary.done}><div className="h-full rounded-full bg-emerald-400" style={{width: agentTaskBoard.summary.total ? `${agentTaskBoard.summary.done / agentTaskBoard.summary.total * 100}%` : '0%'}}/></div>
                    <div className="grid grid-cols-4 gap-1 text-center text-[8px] text-slate-500"><span className="rounded bg-white/5 p-1">{agentTaskBoard.summary.todo} todo</span><span className="rounded bg-white/5 p-1">{agentTaskBoard.summary.inProgress} active</span><span className="rounded bg-white/5 p-1">{agentTaskBoard.summary.done} done</span><span className="rounded bg-white/5 p-1">{agentTaskBoard.summary.blocked} blocked</span></div>
                    <div className="max-h-80 space-y-2 overflow-y-auto">{agentTaskBoard.tasks.map(task => <article key={task.seq} className="rounded-lg border border-white/5 bg-black/20 p-2">
                      <div className="flex items-start justify-between gap-2"><span className="text-[10px] font-medium text-slate-200">{task.seq}. {task.title}</span><span className="shrink-0 text-[8px] text-slate-500">{task.status}</span></div>
                      {task.details && <p className="mt-1 whitespace-pre-wrap text-[9px] text-slate-400">{task.details}</p>}
                      {task.ownerRunId && <p className="mt-1 text-[8px] text-violet-300">Assigned to {agentTree?.children.find(node => node.runId === task.ownerRunId)?.officeRoleName || `agent run ${task.ownerRunId}`}</p>}
                      {task.result && <p className="mt-1 whitespace-pre-wrap text-[9px] text-slate-500">{task.result}</p>}
                    </article>)}</div>
                  </> : <p className="text-[10px] text-slate-500">{agentOrchestrationLoading ? 'Loading task board…' : 'No shared tasks were recorded for this agent run.'}</p>}
                </div>,
                workflows: <div className="space-y-2">
                  <p className="text-[10px] leading-4 text-slate-400">Office workflows are independent of AI agent runs. Open one to inspect the graph, its assigned agent nodes and trigger setup.</p>
                  {officeWorkflows.map(workflow => <button key={workflow.id} type="button" onClick={() => { setSelectedOfficeWorkflowId(workflow.id); setActiveArea('studio') }} className="block w-full rounded-lg border border-white/5 bg-black/20 p-2.5 text-left">
                    <p className="text-[10px] font-semibold text-slate-200">{workflow.name}</p><p className="mt-1 text-[9px] text-slate-500">v{workflow.version} · {workflow.definition.nodes.length} nodes · {workflow.status}</p>
                  </button>)}
                </div>,
                triggers: <div className="space-y-3">
                  <p className="text-[10px] leading-4 text-slate-400">Schedules, incoming webhooks and business events start Office workflow runs. AI employee task runs are launched through the Hire Agent flow.</p>
                  <button type="button" onClick={() => setActiveArea('triggers')} className="rounded-lg border border-violet-300/20 bg-violet-300/5 px-3 py-2 text-[10px] font-semibold text-violet-100">Manage triggers & webhooks</button>
                </div>,
                integrations: <div className="space-y-2">
                  <p className="text-[10px] text-slate-400">Recorded integration actions for this agent run.</p>
                  {agentRunHistory?.actions.length ? agentRunHistory.actions.map(action => <div key={action.id} className="rounded-lg bg-black/20 p-2">
                    <div className="flex items-center justify-between gap-2"><span className="text-[10px] text-slate-200">{action.integration_id} · {action.operation}</span><span className={action.status === 'succeeded' ? 'text-[8px] text-emerald-300' : action.status === 'failed' ? 'text-[8px] text-rose-300' : 'text-[8px] text-amber-300'}>{action.status}</span></div>
                    <p className="mt-1 text-[8px] text-slate-500">{action.tool_name} · {action.duration_ms === null ? 'Duration unavailable' : `${action.duration_ms} ms`}</p>
                  </div>) : <p className="text-[10px] text-slate-500">No integration actions are recorded for this run.</p>}
                  <button type="button" onClick={() => setActiveArea('integrations')} className="text-[10px] font-semibold text-violet-300">Open HTTP & integrations →</button>
                </div>,
                'ai-employee': <div className="space-y-3">
                  <div className="rounded-lg border border-violet-300/10 bg-violet-300/5 p-3"><p className="text-[9px] uppercase tracking-[.14em] text-violet-200">Recorded model</p><p className="mt-1 text-xs font-semibold text-white">{agentRunHistory?.model || selectedAgentDesk.model}</p><p className="mt-1 text-[9px] text-slate-500">{agentRunHistory?.provider || selectedAgentDesk.provider}</p></div>
                  <p className="text-[10px] leading-4 text-slate-400">Role instructions, knowledge sources and tool permissions are managed in the AI Employees workspace.</p>
                  <button type="button" onClick={() => setActiveArea('employees')} className="rounded-lg border border-violet-300/20 bg-violet-300/5 px-3 py-2 text-[10px] font-semibold text-violet-100">Configure AI employees</button>
                  <HireAgentButton onRunStateChange={onAgentRunState}/>
                </div>,
                'execution-history': <div className="space-y-3">
                  <div className="rounded-xl border border-white/5 bg-black/15 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2"><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-slate-500">Durable execution tree</p><button type="button" onClick={() => void refreshAgentOrchestration()} disabled={agentOrchestrationLoading} className="text-[9px] text-violet-300 disabled:opacity-50">{agentOrchestrationLoading ? 'Refreshing…' : 'Refresh'}</button></div>
                    {agentOrchestrationLoading && agentOrchestration.length === 0 ? <p className="text-[10px] text-slate-400">Loading execution state…</p> : agentOrchestrationError ? <p role="status" className="text-[10px] text-amber-300">Execution details are unavailable or could not be loaded.</p> : agentOrchestration.length === 0 ? <p className="text-[10px] text-slate-400">No durable orchestration record was found for this run.</p> :
                      <ol className="space-y-2">{agentOrchestration.map(node => <li key={node.runId} className="rounded-lg border border-white/5 bg-white/[.03] p-2" style={{marginLeft: Math.min(node.depth,3)*8}}>
                        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-[8px] text-slate-300">{node.runId.slice(0,12)}{node.depth===0?' · root':` · child ${node.depth}`}</span><span className="text-[8px] text-slate-400">{node.state.replaceAll('_',' ')}</span></div>
                        <p className="mt-1 text-[8px] text-slate-500">Attempt {node.attempt} · checkpoint {node.checkpointSeq} · provider {node.providerCallState.replaceAll('_',' ')} · lease {node.leaseExpiresAt ? new Date(node.leaseExpiresAt).toLocaleTimeString() : 'none'}</p>
                        {node.state === 'provider_outcome_unknown' && <p className="mt-1 text-[8px] text-amber-200">Outcome is uncertain; automatic replay is blocked to avoid duplicate side effects.</p>}
                        {node.lastErrorCode && <p className="mt-1 text-[8px] text-rose-300">{node.lastErrorCode}</p>}
                        {node.canCancel && <button type="button" disabled={Boolean(cancellingAgentRunId)} onClick={() => void cancelAgentOrchestration(node.runId)} className="mt-2 rounded-md border border-rose-300/20 px-2 py-1 text-[8px] text-rose-200 disabled:opacity-50">{cancellingAgentRunId === node.runId ? 'Requesting cancellation…' : 'Cancel execution tree'}</button>}
                      </li>)}</ol>}
                  </div>
                  <div className="rounded-xl border border-white/5 bg-black/15 p-3">
                    <div className="mb-2 flex items-center justify-between"><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-slate-500">Delegation tree</p><span className="text-[8px] text-slate-500">{agentTree ? `${agentTree.summary.totalAgents} agents` : '—'}</span></div>
                    {agentTreeError ? <p className="text-[10px] text-slate-400">{agentTreeError}</p> : agentTree ? <div className="space-y-2">
                      <div className="flex items-center justify-between rounded-lg border border-violet-300/15 bg-violet-300/5 p-2"><span className="text-[10px] text-violet-100">{agentTree.root.model || selectedAgentDesk.model} · Root agent</span><span className="text-[8px] text-emerald-300">{agentTree.root.status}</span></div>
                      {agentTree.children.map(node => <div key={node.runId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[.03] p-2" style={{marginLeft:Math.min(node.depth,2)*10}}><span className="text-[9px] text-slate-200">{node.officeRoleName || node.model || 'Sub-agent'}{node.officeRoleName ? ` · ${node.model || node.provider}` : ` · ${node.provider}`}</span><span className="text-[8px] text-slate-500">{node.status} · {node.toolCalls} tools · {node.totalTokens.toLocaleString()} tokens</span></div>)}
                    </div> : <p className="text-[10px] text-slate-400">No delegation tree recorded.</p>}
                  </div>
                  <div className="rounded-xl border border-white/5 bg-black/15 p-3" data-testid="office-agent-provider-trace">
                    <div className="mb-2 flex items-center justify-between"><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-slate-500">Provider & tool call trace</p><span className="text-[8px] text-slate-500">{agentRunHistory ? `${agentRunHistory.actions.length} actions` : '—'}</span></div>
                    {agentRunHistoryLoading && !agentRunHistory ? <p className="text-[10px] text-slate-400">Loading provider and tool activity…</p> : agentRunHistoryError ? <p className="text-[10px] text-amber-300">{agentRunHistoryError}</p> : agentRunHistory ? <>
                      <p className="text-[9px] text-slate-400">{agentRunHistory.provider} · {agentRunHistory.model} · {agentRunHistory.status} · {Number(agentRunHistory.total_tokens || 0).toLocaleString()} tokens</p>
                      {agentRunHistory.actions.map(action => <div key={action.id} className="mt-1 rounded-md bg-white/[.03] p-2"><div className="flex justify-between gap-2"><span className="text-[9px] text-slate-200">{action.tool_name} · {action.integration_id}/{action.operation}</span><span className="text-[8px] text-slate-400">{action.status}</span></div><p className="mt-1 text-[8px] text-slate-500">{action.duration_ms === null ? 'Duration unavailable' : `${action.duration_ms} ms`}{action.error_code ? ` · ${action.error_code}` : ''}</p></div>)}
                      {agentTraceView && <div className="mt-2 space-y-1 rounded-md bg-black/20 p-2"><p className="text-[9px] text-slate-300">Decision trail · {agentTraceView.stop.label}</p>{agentTraceView.flags.map(flag => <p key={flag} className="text-[8px] text-amber-200">{flag}</p>)}{agentTraceView.steps.map(step => <p key={step.key} className={step.problem ? 'text-[8px] text-rose-300' : 'text-[8px] text-slate-400'}>{step.text}</p>)}</div>}
                    </> : <p className="text-[10px] text-slate-400">No recent provider/tool history for this run.</p>}
                  </div>
                  <button type="button" onClick={() => navigate('agent-playground')} className="w-full rounded-lg bg-violet-500 px-3 py-2.5 text-[10px] font-semibold text-white hover:bg-violet-400">Open Agent Playground</button>
                  <button type="button" onClick={() => setActiveArea('activity')} className="w-full rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-300">Open all Office Activity</button>
                </div>,
              }}
            />}

          </div> :
          desks.length === 0 && agentDesks.length === 0 ? <p className="rounded-xl border border-dashed border-white/15 p-12 text-center text-sm text-slate-400">No active team members found.</p> :
          <div ref={gridRef} data-testid="virtual-office-grid" className="relative grid min-h-[560px] gap-3 overflow-auto rounded-2xl border border-violet-300/15 bg-[#111827] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,.06),0_24px_70px_rgba(0,0,0,.3)]"
            style={{ gridTemplateColumns: 'repeat(12,minmax(120px,1fr))', gridTemplateRows: `repeat(${rows},140px)`, backgroundImage: 'linear-gradient(30deg,rgba(139,92,246,.10) 12%,transparent 12.5%,transparent 87%,rgba(139,92,246,.10) 87.5%,rgba(139,92,246,.10)),linear-gradient(150deg,rgba(139,92,246,.10) 12%,transparent 12.5%,transparent 87%,rgba(139,92,246,.10) 87.5%,rgba(139,92,246,.10)),radial-gradient(ellipse at 50% 0%,rgba(59,130,246,.12),transparent 65%)', backgroundSize: '56px 32px,56px 32px,100% 100%', backgroundPosition: '0 0,0 0,center' }}
            onPointerMove={moveCursor}>
            {drag && targetMoved && <div aria-hidden data-testid="desk-drop-target" data-occupied={targetOccupant ? 'true' : 'false'}
              className={`pointer-events-none rounded-xl border-2 border-dashed ${targetOccupant ? 'border-red-400/70 bg-red-500/10' : 'border-emerald-400/70 bg-emerald-500/10'}`}
              style={{ gridColumnStart: drag.target.x + 1, gridRowStart: drag.target.y + 1 }} />}
            {desks.map(desk => {
              const member = presenceByUser.get(desk.userId)
              const self = desk.userId === user?.id
              const editable = canEdit(desk)
              const isDragged = drag?.deskId === desk.id
              return <article key={desk.id} data-testid="office-desk" data-desk-id={desk.id} data-x={desk.positionX} data-y={desk.positionY}
                className={`relative flex min-w-0 flex-col rounded-xl border bg-slate-900 p-3 shadow-xl ${isDragged ? 'z-30 border-violet-400/60 opacity-80 shadow-2xl' : 'border-white/10'}`}
                style={{
                  gridColumnStart: desk.positionX + 1, gridRowStart: desk.positionY + 1,
                  ...(isDragged && drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px)`, transition: 'none' } : {}),
                }}>
                <div className="flex items-center gap-2">
                  {editable && <button type="button" data-testid="desk-drag-handle"
                    aria-label={`Move ${desk.memberName}'s desk. Drag it, or use the arrow keys.`}
                    disabled={Boolean(saving)}
                    onPointerDown={event => beginDrag(event, desk)} onPointerMove={continueDrag}
                    onPointerUp={event => finishDrag(event, desk)} onPointerCancel={() => setDrag(null)}
                    onKeyDown={event => handleKeys(event, desk)}
                    className="-ml-1 flex h-9 w-6 shrink-0 cursor-grab touch-none select-none items-center justify-center rounded text-slate-500 hover:text-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-400 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40">
                    <GripVertical className="h-4 w-4" />
                  </button>}
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-violet-700 text-xs font-bold">{desk.memberName.split(/\s+/).map(part => part[0]).join('').slice(0,2).toUpperCase()}</div>
                  <div className="min-w-0 flex-1"><p className="truncate text-xs font-semibold">{desk.memberName}</p><p data-testid="office-member-status" className="text-[10px] capitalize text-slate-500">{desk.role} · {member?.status || (self ? status : 'offline')}</p></div>
                  {saving === desk.id && <Loader2 className="h-3 w-3 animate-spin" />}
                </div>
                <button type="button" onClick={() => { setSelectedHumanDeskId(desk.id); setSelectedAgentDeskId(null); setFloorView('office') }} className="mt-3 w-full rounded-md border border-violet-300/20 bg-violet-500/10 px-2 py-2 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/20">Open office workstation</button>
              </article>
            })}
            {agentDesks.map(desk => (
              <AgentDeskCard key={desk.id} desk={desk as unknown as import('@/services/virtual-office-agent-desks').AgentDesk} onClick={() => setSelectedAgentDeskId(desk.id)} />
            ))}
            {Object.values(cursors).map(cursor => <div key={cursor.userId} className="pointer-events-none absolute z-20 text-[10px] text-cyan-200 drop-shadow"
              style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}><Circle className="mr-1 inline h-2 w-2 fill-cyan-400" />{cursor.displayName}</div>)}
          </div>}
        <OfficeMiniMap desks={floorDesks} agentDesks={floorAgentDesks} onSelectDesk={deskId => { if (floorView === 'arrange') { showDesk(deskId); return }; setSelectedAgentDeskId(null); setSelectedHumanDeskId(deskId); setFloorView('office') }} onSelectAgent={deskId => { setSelectedHumanDeskId(null); setSelectedAgentDeskId(deskId); setFloorView('office') }} />
        <OfficeActivityFeed />

          </>}
          {activeArea === 'dual' && <OfficeDualViewArea
            workflows={officeWorkflows}
            initialWorkflowId={dualWorkflowId}
            onOpenStudio={workflowId => { if (workflowId) { setSelectedOfficeWorkflowId(workflowId); setActiveArea('studio') } }}
          />}
          {activeArea === 'studio' && <>
        <section data-testid="office-workflows" className="mt-6 rounded-2xl border border-violet-300/15 bg-[#111827] p-5 shadow-xl">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><p className="text-[9px] font-semibold uppercase tracking-[.18em] text-cyan-300">Independent office runtime</p><h2 className="mt-1 text-sm font-semibold text-white">Office workflows</h2><p className="mt-1 max-w-2xl text-xs text-slate-400">Create workflows that belong to this office. Their nodes, triggers and execution are stored separately from the main workflow canvas.</p></div>
            <span className="rounded-full border border-emerald-300/20 bg-emerald-300/5 px-3 py-1 text-[10px] text-emerald-200">Canvas independent</span>
          </div>
          <form className="mt-4 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void createOfficeWorkflow() }}>
            <input aria-label="New office workflow name" value={officeWorkflowName} onChange={event => setOfficeWorkflowName(event.target.value)} maxLength={120} placeholder="Name your office workflow" className="min-w-[220px] flex-1 rounded-lg border border-white/10 bg-slate-950 px-3 py-2.5 text-xs text-white outline-none focus:border-violet-400" />
            <button type="submit" disabled={!canManageOffice || !officeWorkflowName.trim() || officeWorkflowSaving} className="rounded-lg bg-violet-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50">{officeWorkflowSaving ? 'Creating…' : 'Create office workflow'}</button>
          </form>
          {officeWorkflowError && <p role="alert" className="mt-3 text-xs text-rose-300">{officeWorkflowError}</p>}
          {officeWorkflowsLoading ? <p className="mt-4 text-xs text-slate-400">Loading office workflows…</p> : officeWorkflows.length === 0 ? <p className="mt-4 rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-slate-500">No office workflows yet. Create one to start building the office's independent automation library.</p> :
            <div className="mt-4 grid gap-2 md:grid-cols-2 xl:grid-cols-3">{officeWorkflows.map(workflow => <button key={workflow.id} type="button" onClick={() => setSelectedOfficeWorkflowId(workflow.id)} aria-pressed={selectedOfficeWorkflowId === workflow.id} className={`rounded-xl border p-3 text-left transition ${selectedOfficeWorkflowId === workflow.id ? 'border-violet-300/50 bg-violet-300/10' : 'border-white/10 bg-slate-950/60 hover:border-white/20'}`}>
              <div className="flex items-start justify-between gap-2"><h3 className="text-xs font-semibold text-white">{workflow.name}</h3><span className="rounded-md bg-white/5 px-2 py-1 text-[9px] capitalize text-slate-400">{workflow.status}</span></div>
              <p className="mt-2 text-[10px] text-slate-400">Version {workflow.version} · {workflow.definition.nodes.length} nodes · {workflow.definition.edges.length} connections</p>
              <p className="mt-1 text-[9px] text-slate-500">Updated {new Date(workflow.updated_at).toLocaleString()}</p>
              <span className="mt-3 inline-block text-[10px] font-semibold text-violet-300">Open Office Node Studio →</span>
            </button>)}</div>}
        </section>
        {selectedOfficeWorkflow && <OfficeWorkflowStudio
          canManage={canManageOffice}
          workflow={selectedOfficeWorkflow}
          onOpenDualView={workflowId => { setDualWorkflowId(workflowId); setActiveArea('dual') }}
          onUpdated={updated => setOfficeWorkflows(current => current.map(item => item.id === updated.id ? updated : item))}
          onClose={() => setSelectedOfficeWorkflowId(null)}
        />}

          </>}
          {activeArea === 'triggers' && <OfficeTriggersWorkspace canManage={canManageOffice} onOpenWorkflow={workflowId => { setSelectedOfficeWorkflowId(workflowId); setActiveArea('studio') }} />}
          {activeArea === 'integrations' && <OfficeIntegrationsWorkspace workflows={officeWorkflows} onOpenWorkflow={workflowId => { setSelectedOfficeWorkflowId(workflowId); setActiveArea('studio') }} />}
          {activeArea === 'employees' && <OfficeEmployeesWorkspace canManage={canManageOffice} onRunStateChange={onAgentRunState} />}
          {activeArea === 'activity' && <OfficeActivityWorkspace canManage={canManageOffice} />}
        </main>
      </div>
    </div>
  )
}
