'use client'

// ===== Virtual Office — the floor's data hook =====
//
// One hook owns the whole office snapshot: load, 12s polling refresh, and
// every mutation (seating, arrangement, hiring, runs, approvals, controls).
// The floor renders straight from this snapshot; nothing is faked client-side.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/api-client'
import { describeApiFailure } from '@/lib/api-failure'
import { RESUME_CONFIRM_CODE } from '@/services/virtual-office/office-resume-safety'
import { useAppStore } from '@/lib/store'
import {
  floorIssueMessage,
  OFFICE_SAMPLE_WEBHOOK_PAYLOAD,
  type ApprovalDecision,
  type OfficeDesk,
  type OfficeFloorIssue,
  type OfficeSnapshot,
  type RunStepTrace,
  type WorkflowNodeType,
  type HireAgentInput,
} from '@/lib/office-types'
import { OFFICE_PACKET_ROUTE, buildPacketPath } from '@/services/virtual-office/floor-layout'
import { useOfficeRealtime } from './use-office-realtime'
import { lessonNotice, type LessonOutcome } from '@/services/virtual-office/office-learning-rules'

const EMPTY_SNAPSHOT: OfficeSnapshot = {
  canvas: { x: 0, y: 0, width: 1180, height: 860 },
  hallway: { x: 20, y: 340, width: 1140, height: 90 },
  departments: [],
  rooms: [],
  desks: [],
  agents: [],
  knowledgeStations: [],
  runs: [],
  activity: [],
  nodes: [],
  connections: [],
  controls: { paused: false, maxRunsPerWorkflow: 50 },
  counters: { runningNow: 0, waitingForApproval: 0, failed24h: 0, runs24h: 0, agentsWorking: 0 },
  guardrailWarnings: [],
  floorIssue: null,
}

const POLL_INTERVAL_MS = 12_000

export interface OfficeApiError extends Error {
  status?: number
  details?: Array<{ deskCode: string; roleTitle: string; message: string }>
}

async function officeRequest<T>(promise: Promise<{ success: boolean; error?: string; data?: T }>): Promise<T> {
  const response = await promise
  if (!response.success) throw new Error(response.error || 'The office request failed')
  return response.data as T
}

export function useOfficeFloor() {
  const [snapshot, setSnapshot] = useState<OfficeSnapshot>(EMPTY_SNAPSHOT)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [floorIssue, setFloorIssue] = useState<OfficeFloorIssue | null>(null)
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const user = useAppStore(s => s.user)
  const orgId = user?.orgId ?? null

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true)
    try {
      const data = await officeRequest<OfficeSnapshot>(api.get('/api/v1/virtual-office'))
      setSnapshot(data || EMPTY_SNAPSHOT)
      setFloorIssue(data?.floorIssue ?? null)
      setError('')
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : 'The office floor could not be loaded')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  // Live updates: any office table change (migration 0185 realtime
  // publication) triggers a debounced silent refresh. The interval below
  // remains as the fallback for environments without realtime.
  const { live } = useOfficeRealtime({
    orgId,
    enabled: Boolean(orgId),
    onInvalidate: () => { void refresh(true) },
  })

  useEffect(() => {
    void refresh()
    pollTimer.current = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refresh(true)
    }, POLL_INTERVAL_MS)
    return () => {
      if (pollTimer.current) clearInterval(pollTimer.current)
      pollTimer.current = null
    }
  }, [refresh])

  // ── Derived ───────────────────────────────────────────
  const desksByCode = useMemo(() => new Map(snapshot.desks.map(desk => [desk.deskCode, desk])), [snapshot.desks])
  const agentsById = useMemo(() => new Map(snapshot.agents.map(agent => [agent.id, agent])), [snapshot.agents])
  const pendingApprovals = useMemo(() => snapshot.runs.filter(run => run.status === 'waiting_approval'), [snapshot.runs])
  const activeRun = useMemo(
    () => snapshot.runs.find(run => run.status === 'queued' || run.status === 'running' || run.status === 'waiting_approval') || null,
    [snapshot.runs],
  )
  const packetPath = useMemo(
    () => buildPacketPath(desksByCode, OFFICE_PACKET_ROUTE),
    [desksByCode],
  )
  const openSeats = useMemo(() => snapshot.desks.filter(desk => !desk.assignedAgentId && desk.autonomyTier !== 'HUMAN_AUTHORITY'), [snapshot.desks])

  // ── Mutations (each refreshes the snapshot) ───────────
  const withRefresh = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action()
      await refresh(true)
      return true
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'The office action failed')
      return false
    }
  }, [refresh])

  const assignAgent = useCallback((deskId: string, agentId: string) =>
    withRefresh(() => officeRequest(api.patch(`/api/v1/virtual-office/desks/${deskId}`, { action: 'assign', agentId }))), [withRefresh])

  const unseatDesk = useCallback((deskId: string) =>
    withRefresh(() => officeRequest(api.patch(`/api/v1/virtual-office/desks/${deskId}`, { action: 'unseat' }))), [withRefresh])

  // Rename / remove answer with the server's reason (or null on success) so the desk dialog can show it.
  const deskAction = useCallback(async (action: () => Promise<unknown>): Promise<string | null> => {
    try {
      await action()
      await refresh(true)
      return null
    } catch (actionError) {
      return actionError instanceof Error ? actionError.message : 'The office action failed'
    }
  }, [refresh])

  const renameDesk = useCallback((deskId: string, roleTitle: string) =>
    deskAction(() => officeRequest(api.patch(`/api/v1/virtual-office/desks/${deskId}`, { action: 'rename', roleTitle }))), [deskAction])

  const removeDesk = useCallback((deskId: string) =>
    deskAction(() => officeRequest(api.patch(`/api/v1/virtual-office/desks/${deskId}`, { action: 'remove' }))), [deskAction])

  const moveDesk = useCallback((deskId: string, posX: number, posY: number, roomId?: string) =>
    withRefresh(() => officeRequest(api.patch(`/api/v1/virtual-office/desks/${deskId}`, { action: 'move', posX, posY, roomId }))), [withRefresh])

  const addDesk = useCallback((roleTitle: string, roomId: string, autonomyTier?: 'AUTO' | 'SUPERVISED') =>
    withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/desks', { roleTitle, roomId, autonomyTier }))), [withRefresh])

  // Change the model a seated employee runs on. Answers with the server's reason when refused, null when done.
  const changeAgentModel = useCallback((agentId: string, model: string) =>
    deskAction(() => officeRequest(api.patch(`/api/v1/virtual-office/agents/${agentId}`, { model }))), [deskAction])

  const hireAgent = useCallback((input: HireAgentInput) =>
    withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/agents', input))), [withRefresh])

  const offboardAgent = useCallback((agentId: string) =>
    withRefresh(() => officeRequest(api.delete(`/api/v1/virtual-office/agents/${agentId}`))), [withRefresh])

  const startRun = useCallback((subject: string, triggerKind: 'manual_test' | 'webhook' = 'manual_test', workflowId?: string, workflowName?: string) =>
    withRefresh(async () => {
      try {
        await officeRequest(api.post('/api/v1/virtual-office/runs', { subject, triggerKind, workflowId, workflowName }))
      } catch (runError) {
        // Guardrail/pause/cap responses arrive as non-2xx with a JSON body the
        // generic client surfaces as ApiClientError; rethrow with its message.
        throw runError instanceof Error ? runError : new Error('The run could not start')
      }
    }), [withRefresh])

  const decideApproval = useCallback((runId: string, decision: ApprovalDecision, editedSummary?: string, lesson?: string) =>
    withRefresh(async () => {
      setNotice('')
      const result = await officeRequest<{ awaitingSecondApproval?: boolean; lesson?: LessonOutcome }>(api.post(`/api/v1/virtual-office/approvals/${runId}`, { decision, editedSummary, ...(lesson?.trim() ? { lesson: lesson.trim() } : {}) }))
      // Two-person approval: the first approval is kept and the run keeps waiting. Say so, so it is not mistaken for a failure.
      if (result?.awaitingSecondApproval) setNotice('Your approval is recorded. A different owner or admin must approve it too before anything is sent.')
      const learned = lessonNotice(result?.lesson)
      if (learned) setNotice(current => (current ? `${current} ${learned}` : learned))
    }), [withRefresh])

  // Resume a run a restart stopped. Answers whether it worked, or whether a person must confirm an outside step first.
  const resumeRun = useCallback(async (runId: string, confirmed = false): Promise<{ ok: true } | { ok: false; needsConfirm: boolean; message: string }> => {
    try {
      await api.post(`/api/v1/virtual-office/runs/${runId}/resume`, { confirmed })
      await refresh(true)
      return { ok: true }
    } catch (failure) {
      const reason = describeApiFailure(failure, 'The run could not be resumed.')
      return { ok: false, needsConfirm: reason.code === RESUME_CONFIRM_CODE, message: reason.message }
    }
  }, [refresh])

  const updateControls = useCallback((patch: { paused?: boolean; maxRunsPerWorkflow?: number }) =>
    withRefresh(() => officeRequest(api.patch('/api/v1/virtual-office/controls', patch))), [withRefresh])

  const createDepartment = useCallback((name: string, color?: string) =>
    withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/departments', { name, color }))), [withRefresh])

  // ── Node engine (Office Node Studio graph) ──────────
  const createNode = useCallback((input: { type: WorkflowNodeType; label?: string; deskCode?: string; position?: { x: number; y: number }; config?: unknown }) =>
    withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/nodes', input))), [withRefresh])

  const updateNode = useCallback((nodeId: string, patch: { label?: string; deskCode?: string | null; position?: { x: number; y: number }; config?: unknown }) =>
    withRefresh(() => officeRequest(api.patch(`/api/v1/virtual-office/nodes/${nodeId}`, patch))), [withRefresh])

  const deleteNode = useCallback((nodeId: string) =>
    withRefresh(() => officeRequest(api.delete(`/api/v1/virtual-office/nodes/${nodeId}`))), [withRefresh])

  const connectNodes = useCallback((sourceNodeId: string, targetNodeId: string, label?: string, condition?: string, handoffNote?: string) =>
    withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/connections', { sourceNodeId, targetNodeId, label, condition, handoffNote }))), [withRefresh])

  const deleteConnection = useCallback((connectionId: string) =>
    withRefresh(() => officeRequest(api.delete(`/api/v1/virtual-office/connections/${connectionId}`))), [withRefresh])

  /** Fire the built-in lead.submitted sample payload at the office intake webhook. */
  const sendSampleWebhook = useCallback(async (): Promise<boolean> => {
    return withRefresh(() => officeRequest(api.post('/api/v1/virtual-office/webhooks/intake', { ...OFFICE_SAMPLE_WEBHOOK_PAYLOAD, eventId: `sample-${crypto.randomUUID()}` })))
  }, [withRefresh])

  const loadRunSteps = useCallback(async (runId: string) => {
    try {
      const data = await officeRequest<{ steps: RunStepTrace[] }>(api.get(`/api/v1/virtual-office/steps?runId=${encodeURIComponent(runId)}`))
      return data.steps || []
    } catch {
      return []
    }
  }, [])

  const loadDeskSteps = useCallback(async (deskCode: string) => {
    try {
      const data = await officeRequest<{ steps: RunStepTrace[] }>(api.get(`/api/v1/virtual-office/steps?deskCode=${encodeURIComponent(deskCode)}&limit=10`))
      return data.steps || []
    } catch {
      return []
    }
  }, [])

  const clearError = useCallback(() => setError(''), [])
  const clearNotice = useCallback(() => setNotice(''), [])

  return {
    snapshot,
    loading,
    refreshing,
    error,
    notice,
    clearNotice,
    floorIssue,
    floorIssueText: floorIssue ? floorIssueMessage(floorIssue) : '',
    live,
    desksByCode,
    agentsById,
    pendingApprovals,
    activeRun,
    packetPath,
    openSeats,
    refresh,
    assignAgent,
    unseatDesk,
    renameDesk,
    removeDesk,
    moveDesk,
    addDesk,
    hireAgent,
    changeAgentModel,
    resumeRun,
    offboardAgent,
    startRun,
    decideApproval,
    updateControls,
    createDepartment,
    createNode,
    updateNode,
    deleteNode,
    connectNodes,
    deleteConnection,
    sendSampleWebhook,
    loadRunSteps,
    loadDeskSteps,
    clearError,
  }
}

export type OfficeFloorController = ReturnType<typeof useOfficeFloor>

/** The seated agent for a desk, if any. */
export function seatedAgent(desk: OfficeDesk, agentsById: Map<string, import('@/lib/office-types').AIEmployee>) {
  return desk.assignedAgentId ? agentsById.get(desk.assignedAgentId) ?? null : null
}
