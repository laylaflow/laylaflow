'use client'

// Agent orchestration inspector state for the Virtual Office page:
// orchestration summaries, delegation tree, task board and run history for
// the selected agent desk, with generation-fenced polling and cancellation.

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

export type AgentOrchestrationSummary = {
  runId: string; rootRunId: string; parentRunId: string | null; depth: number
  state: string; checkpointSeq: number; checkpointKind: string | null
  providerCallState: string; attempt: number; leaseExpiresAt: string | null
  lastErrorCode: string | null; createdAt: string; updatedAt: string
  finishedAt: string | null; canCancel: boolean
}
export type AgentTreeNode = {
  runId: string; parentRunId: string | null; depth: number
  status: 'running' | 'completed' | 'failed' | 'refused'
  provider: string; model: string; toolCalls: number; totalTokens: number
  startedAt: string; finishedAt: string | null; childRunIds: string[]
  officeRoleId?: string | null; officeRoleName?: string | null
}
export type AgentTree = {
  rootRunId: string; root: AgentTreeNode; children: AgentTreeNode[]
  summary: { totalAgents: number; running: number; completed: number; failed: number; totalToolCalls: number; totalTokens: number }
}
export type AgentBoardTask = {
  seq: number; title: string; details: string | null
  status: 'todo' | 'in_progress' | 'done' | 'blocked'
  creatorRunId: string; ownerRunId: string | null; result: string | null
}
export type AgentTaskBoard = {
  rootRunId: string; tasks: AgentBoardTask[]
  summary: { total: number; todo: number; inProgress: number; done: number; blocked: number }
}

export type AgentRunHistoryAction = {
  id: string; tool_name: string; integration_id: string; operation: string
  status: 'running' | 'succeeded' | 'failed'; duration_ms: number | null; error_code: string | null
}
export type AgentRunHistoryRecord = {
  id: string; provider: string; model: string; status: string; total_tokens: number | null
  error_code: string | null; trace?: unknown; actions: AgentRunHistoryAction[]
}

export function useAgentOrchestration({
  agentRunId,
  agentStatus,
  onCancelled,
}: {
  /** agentRunId of the selected desk, or null when no desk is selected */
  agentRunId: string | null
  /** execution status of the selected desk ('active' polls faster) */
  agentStatus?: string
  /** called after a cancellation request is accepted, e.g. to refresh the office */
  onCancelled?: () => Promise<void> | void
}) {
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
  const agentRefreshGeneration = useRef(0)

  const refreshAgentOrchestration = useCallback(async () => {
    const runId = agentRunId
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
  }, [agentRunId])

  const cancelAgentOrchestration = useCallback(async (runId: string) => {
    if (cancellingAgentRunId) return
    setCancellingAgentRunId(runId)
    try {
      const result = await api.delete<{ runId: string; cancellationRequested: boolean }>(`/api/v1/ai/agent/orchestration/${encodeURIComponent(runId)}`)
      if (!result.success) throw new Error(result.error)
      toast.success('Cancellation requested')
      await refreshAgentOrchestration()
      await onCancelled?.()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not cancel this execution')
    } finally {
      setCancellingAgentRunId(null)
    }
  }, [cancellingAgentRunId, refreshAgentOrchestration, onCancelled])

  useEffect(() => {
    if (!agentRunId) {
      // Clear synchronously on selection close; the callback also fences
      // responses from the previously selected run.
      void refreshAgentOrchestration()
      return
    }
    void refreshAgentOrchestration()
    const timer = window.setInterval(() => void refreshAgentOrchestration(), agentStatus === 'active' ? 5000 : 15000)
    return () => { window.clearInterval(timer); agentRefreshGeneration.current += 1 }
  }, [agentRunId, agentStatus, refreshAgentOrchestration])

  return {
    agentOrchestration,
    agentOrchestrationLoading,
    agentOrchestrationError,
    agentTree,
    agentTreeError,
    agentTaskBoard,
    agentRunHistory,
    agentRunHistoryLoading,
    agentRunHistoryError,
    cancellingAgentRunId,
    cancelAgentOrchestration,
    refreshAgentOrchestration,
  }
}
