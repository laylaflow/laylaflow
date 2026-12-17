'use client'

import { explainError } from '@/lib/friendly-error'

import { useEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Clock,
  Play,
  FileJson,
  Zap,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Loader2,
  MinusCircle,
  Sparkles,
  ShieldCheck,
  RefreshCw,
  SkipBack,
  SkipForward,
  Pause,
} from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { useAppStore } from '@/lib/store'
import { TEST_MODELS_MARKER } from '@/lib/ai-tier-constants'
import type { ExecutionStatus, NodeExecutionStatus } from '@/lib/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { api, ApiClientError } from '@/lib/api-client'
import { RunEvalCard } from '@/components/executions/run-eval-card'

// ---- Status Config ----

const EXECUTION_STATUS_CONFIG: Record<
  ExecutionStatus,
  { dotClass: string; bgClass: string; label: string; icon: React.ReactNode }
> = {
  completed: {
    dotClass: 'bg-emerald-500',
    bgClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    label: 'Completed',
    icon: <CheckCircle2 className="h-5 w-5 text-emerald-500" />,
  },
  running: {
    dotClass: 'bg-teal-500',
    bgClass: 'bg-teal-50 text-teal-700 border-teal-200',
    label: 'Running',
    icon: <Loader2 className="h-5 w-5 text-teal-500 animate-spin" />,
  },
  failed: {
    dotClass: 'bg-rose-500',
    bgClass: 'bg-rose-50 text-rose-700 border-rose-200',
    label: 'Failed',
    icon: <XCircle className="h-5 w-5 text-rose-500" />,
  },
  timeout: {
    dotClass: 'bg-orange-500',
    bgClass: 'bg-orange-50 text-orange-700 border-orange-200',
    label: 'Timeout',
    icon: <AlertTriangle className="h-5 w-5 text-orange-500" />,
  },
  pending: {
    dotClass: 'bg-slate-400',
    bgClass: 'bg-slate-50 text-slate-600 border-slate-200',
    label: 'Pending',
    icon: <Clock className="h-5 w-5 text-slate-400" />,
  },
  waiting: {
    dotClass: 'bg-amber-500',
    bgClass: 'bg-amber-50 text-amber-700 border-amber-200',
    label: 'Waiting',
    icon: <Clock className="h-5 w-5 text-amber-500" />,
  },
  cancelled: {
    dotClass: 'bg-slate-400',
    bgClass: 'bg-slate-50 text-slate-600 border-slate-200',
    label: 'Cancelled',
    icon: <MinusCircle className="h-5 w-5 text-slate-400" />,
  },
}

const NODE_STATUS_DOT: Record<NodeExecutionStatus, string> = {
  success: 'bg-emerald-500',
  waiting: 'bg-amber-500',
  error: 'bg-rose-500',
  running: 'bg-yellow-500',
  pending: 'bg-slate-300',
  skipped: 'bg-slate-300',
  timeout: 'bg-orange-500',
}

const NODE_STATUS_BADGE: Record<NodeExecutionStatus, string> = {
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  waiting: 'bg-amber-50 text-amber-700 border-amber-200',
  error: 'bg-rose-50 text-rose-700 border-rose-200',
  running: 'bg-yellow-50 text-yellow-700 border-yellow-200',
  pending: 'bg-slate-50 text-slate-600 border-slate-200',
  skipped: 'bg-slate-50 text-slate-500 border-slate-200',
  timeout: 'bg-orange-50 text-orange-700 border-orange-200',
}

const NODE_TYPE_LABELS: Record<string, string> = {
  trigger: 'Trigger',
  action: 'Action',
  condition: 'Condition',
  loop: 'Loop',
  ai_agent: 'AI Agent',
  wait: 'Wait',
  merge: 'Merge',
  sub_workflow: 'Sub Workflow',
  data_store: 'Data Store',
  transform: 'Transform',
  http_request: 'HTTP Request',
  code: 'Code',
  delay: 'Delay',
  router: 'Router',
  iterator: 'Iterator',
  aggregator: 'Aggregator',
  formula: 'Formula',
  mapper: 'Data Mapper',
  human_approval: 'Human Approval',
  custom_connector: 'Custom Connector',
  mcp_tool: 'MCP Tool',
  spreadsheet: 'Spreadsheet',
  github: 'GitHub',
  calendar_event: 'Calendar Event',
  zendesk_ticket: 'Zendesk Ticket',
  freshdesk_ticket: 'Freshdesk Ticket',
  helpscout_conversation: 'Help Scout Conversation',
}

// ---- Helpers ----

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = seconds / 60
  return `${minutes.toFixed(1)}m`
}

function summarizeParallelNodeRuns(rows: readonly import('@/lib/types').NodeExecution[]): { waves: number; maxConcurrent: number } {
  const intervals = rows.flatMap(row => {
    const start = Date.parse(row.startedAt || '')
    const end = row.finishedAt ? Date.parse(row.finishedAt) : Date.now()
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? [{ start, end }] : []
  }).sort((a, b) => a.start - b.start || a.end - b.end)

  const events = intervals.flatMap(interval => [
    { at: interval.start, delta: 1 },
    { at: interval.end, delta: -1 },
  ]).sort((a, b) => a.at - b.at || a.delta - b.delta)
  let active = 0
  let maxConcurrent = 1
  for (const event of events) {
    active += event.delta
    maxConcurrent = Math.max(maxConcurrent, active)
  }

  let waves = 0
  let groupEnd = Number.NEGATIVE_INFINITY
  let groupCount = 0
  for (const interval of intervals) {
    if (groupCount === 0 || interval.start >= groupEnd) {
      if (groupCount > 1) waves += 1
      groupCount = 1
      groupEnd = interval.end
      continue
    }
    groupCount += 1
    groupEnd = Math.max(groupEnd, interval.end)
  }
  if (groupCount > 1) waves += 1
  return { waves, maxConcurrent }
}

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

// ---- Sub-components ----

function JsonBlock({
  data,
  label,
}: {
  data: Record<string, unknown>
  label: string
}) {
  const isEmpty = Object.keys(data).length === 0
  const ephemeralMedia = Array.isArray(data.ephemeralMedia)
    ? data.ephemeralMedia.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : []
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">
        {label}
      </p>
      {ephemeralMedia.length > 0 && <div className="mb-2 space-y-2">{ephemeralMedia.map((media, index) => {
        const url = typeof media.url === 'string' && media.url.startsWith('https://') ? media.url : ''
        const expiresAt = typeof media.expiresAt === 'string' ? media.expiresAt : ''
        const mimeType = typeof media.mimeType === 'string' ? media.mimeType : 'media'
        const sizeBytes = Number(media.sizeBytes) || 0
        return <div key={String(media.key || index)} className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900"><p className="font-medium">Temporary media · {mimeType} · {Math.ceil(sizeBytes / 1024)} KB</p>{url && <a href={url} target="_blank" rel="noreferrer" className="mt-1 inline-block underline">Open staged media</a>}{expiresAt && <p className="mt-1 text-sky-700">Expires {new Date(expiresAt).toLocaleString()}</p>}</div>
      })}</div>}
      <pre className="max-h-48 overflow-auto rounded-lg bg-slate-800 p-3 text-xs leading-relaxed text-slate-200">
        <code className="font-mono">
          {isEmpty
            ? '{ \u200b}'
            : JSON.stringify(data, null, 2)}
        </code>
      </pre>
    </div>
  )
}

function ErrorBlock({
  error,
}: {
  error: { message: string; code?: string; stack?: string; retryable?: boolean }
}) {
  const friendly = explainError(error)
  return (
    <Card className="border-rose-200 bg-rose-50" data-testid="friendly-error">
      <CardContent className="p-4">
        <div className="flex items-start gap-3">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-rose-800">{friendly.title}</p>
            <p className="mt-1 text-sm text-rose-700">
              <span className="font-medium">What to do: </span>{friendly.action}
            </p>
            {friendly.checkBeforeRerun && (
              <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
                Check before you run this step again: it may already have gone through.
              </p>
            )}
            {error.retryable && (
              <Badge
                variant="outline"
                className="mt-2 border-amber-300 bg-amber-50 text-amber-700"
              >
                Retryable
              </Badge>
            )}
            <details className="mt-2 text-xs text-rose-600">
              <summary className="cursor-pointer select-none">Technical details</summary>
              <p className="mt-1 break-words font-mono">{error.message}</p>
              {error.code && <p className="mt-1 font-mono">Code: {error.code}</p>}
            </details>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

// ---- Timeline Item ----

function TimelineItem({
  nodeExec,
  index,
  isLast,
  onRunFromStep,
  runFromStepPending,
}: {
  key?: React.Key
  nodeExec: import('@/lib/types').NodeExecution
  index: number
  isLast: boolean
  /** Present only on failed/timeout runs: rerun the workflow from this step, keeping its upstream results. */
  onRunFromStep?: (nodeId: string) => void
  runFromStepPending?: string | null
}) {
  const [expanded, setExpanded] = useState(false)
  const dotColor = NODE_STATUS_DOT[nodeExec.status]
  const badgeClass = NODE_STATUS_BADGE[nodeExec.status]
  const isRunning = nodeExec.status === 'running'

  return (
    <motion.div
      custom={index}
      initial="hidden"
      animate="visible"
      variants={{
        hidden: { opacity: 0, x: -16 },
        visible: (i: number) => ({
          opacity: 1,
          x: 0,
          transition: { delay: i * 0.08, duration: 0.35, ease: 'easeOut' },
        }),
      }}
      className="relative flex gap-4"
    >
      {/* Timeline Line & Dot */}
      <div className="flex flex-col items-center">
        <span
          className={`relative z-10 mt-5 block h-4 w-4 shrink-0 rounded-full border-2 border-white ${dotColor} ${isRunning ? 'animate-pulse' : ''}`}
        />
        {!isLast && (
          <span className="w-px flex-1 bg-slate-200" />
        )}
      </div>

      {/* Card */}
      <div className={`mb-4 flex-1 ${isLast ? 'mb-0' : ''}`}>
        <Card
          className="cursor-pointer transition-shadow hover:shadow-md"
          onClick={() => setExpanded(!expanded)}
        >
          <CardContent className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-slate-800">
                  {nodeExec.nodeId}
                </span>
                <Badge
                  variant="outline"
                  className="border-slate-200 bg-slate-50 text-xs text-slate-600"
                >
                  {NODE_TYPE_LABELS[nodeExec.nodeType] || nodeExec.nodeType}
                </Badge>
                <Badge variant="outline" className={`text-xs ${badgeClass}`}>
                  {nodeExec.status}
                  {isRunning && (
                    <span className="ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-yellow-500" />
                  )}
                </Badge>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                {onRunFromStep && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-teal-700 transition-colors hover:bg-teal-50 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={runFromStepPending !== undefined && runFromStepPending !== null}
                    onClick={(event) => {
                      event.stopPropagation()
                      onRunFromStep(nodeExec.nodeId)
                    }}
                    aria-label={`Run the workflow again from step ${nodeExec.nodeId}, keeping the results of the steps before it`}
                    title="Run from this step — steps before it keep their recorded results"
                  >
                    {runFromStepPending === nodeExec.nodeId ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Play className="h-3 w-3" />
                    )}
                    Run from here
                  </button>
                )}
                {nodeExec.durationMs !== null && (
                  <span className="font-mono">
                    {formatDuration(nodeExec.durationMs)}
                  </span>
                )}
                {expanded ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
              <span>
                Started: {formatTime(nodeExec.startedAt)}
              </span>
              <span>
                Finished: {formatTime(nodeExec.finishedAt)}
              </span>
            </div>

            {/* Error display */}
            {nodeExec.error && (
              <div className="mt-3" onClick={(e) => e.stopPropagation()}>
                <ErrorBlock error={nodeExec.error} />
              </div>
            )}

            {/* Expanded Detail */}
            <AnimatePresence>
              {expanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.25, ease: 'easeInOut' }}
                  className="overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mt-4 space-y-4">
                    <JsonBlock data={nodeExec.input} label="Input" />
                    {(nodeExec.output as Record<string, unknown> | null)?.modelSource === 'test' && (
                      <p className="text-xs text-amber-700">Ran on the cheaper test model ({String((nodeExec.output as Record<string, unknown>).model)}).</p>
                    )}
                    <JsonBlock data={nodeExec.output} label="Output" />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </CardContent>
        </Card>
      </div>
    </motion.div>
  )
}

// ---- Main Component ----

export default function ExecutionDetailPage() {
  const {
    goBack,
    selectedExecutionId,
    executions,
    nodeExecutions,
    selectExecution,
    fetchExecutions,
    fetchExecutionById,
    fetchNodeExecutions,
  } = useAppStore()

  const [showRawLogs, setShowRawLogs] = useState(false)
  const [nodeSearch, setNodeSearch] = useState('')
  const [nodeStatusFilter, setNodeStatusFilter] = useState<'all' | NodeExecutionStatus>('all')
  const [replayIndex, setReplayIndex] = useState(0)
  const [isReplayPlaying, setIsReplayPlaying] = useState(false)
  const [isDiagnosing, setIsDiagnosing] = useState(false)
  const [diagnosis, setDiagnosis] = useState<Record<string, unknown> | null>(null)
  const [diagnosisError, setDiagnosisError] = useState('')
  type AiIncident = {
    id: string
    status: 'diagnosed' | 'pending_review' | 'approved' | 'rejected' | 'applied' | 'stale' | 'expired'
    baseWorkflowVersion: number
    proposalSha256: string | null
    proposalDiff: Array<{ nodeId: string; path: string; before: unknown; after: unknown; rationale: string }>
    diagnosis: Record<string, unknown>
    reviewNote: string | null
    selfApproved: boolean
    reviewedBy: string | null
    appliedBy: string | null
    reviewedAt: string | null
    appliedVersion: number | null
    outcomeStatus: 'awaiting_verification' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled' | null
    outcomeExecutionId: string | null
    outcomeRecordedAt: string | null
    createdAt: string
    events: Array<{ id: string; actorId: string | null; eventType: string; createdAt: string }>
  }
  const [aiIncidents, setAiIncidents] = useState<AiIncident[]>([])
  const [incidentError, setIncidentError] = useState('')
  const [incidentActionPending, setIncidentActionPending] = useState<string | null>(null)
  const currentUser = useAppStore(state => state.user)
  const canReviewAiIncidents = currentUser?.role === 'owner' || currentUser?.role === 'admin'
  type ReconciliationEvent = { decision: string; provider_reference: string | null; actor_id: string; created_at: string }
  type AmbiguousAction = { nodeExecutionId: string; nodeId: string; nodeType: string; errorCode: string; message: string; reconciliationStatus: string; history: ReconciliationEvent[] }
  const [ambiguousActions, setAmbiguousActions] = useState<AmbiguousAction[]>([])
  const [reconciliationError, setReconciliationError] = useState('')
  const [reconciliationNotice, setReconciliationNotice] = useState('')
  const [reconcilingNode, setReconcilingNode] = useState<string | null>(null)

  const execution = executions.find((e) => e.id === selectedExecutionId)
  const nodeExecs = selectedExecutionId
    ? nodeExecutions[selectedExecutionId] || []
    : []
  const filteredNodeExecs = nodeExecs.filter((item) => {
    const query = nodeSearch.trim().toLowerCase()
    const matchesQuery = !query || item.nodeId.toLowerCase().includes(query) || item.nodeType.toLowerCase().includes(query) || (item.error?.message || '').toLowerCase().includes(query)
    return matchesQuery && (nodeStatusFilter === 'all' || item.status === nodeStatusFilter)
  })
  const replayNode = filteredNodeExecs.length > 0 ? filteredNodeExecs[Math.min(replayIndex, filteredNodeExecs.length - 1)] : null
  const parallelRunSummary = summarizeParallelNodeRuns(nodeExecs)
  const isLiveExecution = Boolean(execution && ['pending', 'running', 'waiting'].includes(execution.status))
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isReplaying, setIsReplaying] = useState(false)
  const [isResuming, setIsResuming] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [isContinuing, setIsContinuing] = useState(false)
  const [stepReplayNodeId, setStepReplayNodeId] = useState<string | null>(null)
  const [replayError, setReplayError] = useState('')
  const fullReplayRequestKeyRef = useRef<string | null>(null)

  const refreshExecution = async () => {
    if (!selectedExecutionId) return
    setIsRefreshing(true)
    try {
      await Promise.all([
        fetchExecutionById(selectedExecutionId),
        fetchNodeExecutions(selectedExecutionId),
      ])
    } finally {
      setIsRefreshing(false)
    }
  }

  useEffect(() => {
    setReplayIndex((current) => Math.max(0, Math.min(current, filteredNodeExecs.length - 1)))
    setIsReplayPlaying(false)
  }, [selectedExecutionId, nodeSearch, nodeStatusFilter, filteredNodeExecs.length])

  useEffect(() => {
    if (!isReplayPlaying || filteredNodeExecs.length < 2) return
    const timer = window.setInterval(() => {
      setReplayIndex((current) => {
        if (current >= filteredNodeExecs.length - 1) {
          setIsReplayPlaying(false)
          return current
        }
        return current + 1
      })
    }, 1400)
    return () => window.clearInterval(timer)
  }, [isReplayPlaying, filteredNodeExecs.length])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return
      if (event.key === 'ArrowLeft') { event.preventDefault(); setIsReplayPlaying(false); setReplayIndex((i) => Math.max(0, i - 1)) }
      if (event.key === 'ArrowRight') { event.preventDefault(); setIsReplayPlaying(false); setReplayIndex((i) => Math.min(filteredNodeExecs.length - 1, i + 1)) }
      if (event.key === ' ') { event.preventDefault(); setIsReplayPlaying((playing) => !playing) }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [filteredNodeExecs.length])

  useEffect(() => {
    if (!selectedExecutionId) return
    void Promise.all([
      fetchExecutionById(selectedExecutionId),
      fetchNodeExecutions(selectedExecutionId),
    ])
    if (!isLiveExecution) return
    const timer = window.setInterval(() => {
      void Promise.all([
        fetchExecutionById(selectedExecutionId),
        fetchNodeExecutions(selectedExecutionId),
      ])
    }, 3000)
    return () => window.clearInterval(timer)
  }, [selectedExecutionId, isLiveExecution, fetchExecutionById, fetchNodeExecutions])

  useEffect(() => {
    setAiIncidents([])
    setIncidentError('')
    if (!selectedExecutionId) return
    let cancelled = false
    void api.get<AiIncident[]>(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(selectedExecutionId)}`)
      .then(response => {
        if (cancelled) return
        if (!response.success) throw new Error(response.error || 'Could not load incident history')
        setAiIncidents(response.data || [])
        setIncidentError('')
      })
      .catch(error => {
        if (cancelled) return
        setIncidentError(error instanceof Error ? error.message : 'Could not load incident history')
        setAiIncidents([])
      })
    return () => { cancelled = true }
  }, [selectedExecutionId])

  useEffect(() => {
    if (!selectedExecutionId || execution?.status !== 'failed') {
      setAmbiguousActions([])
      setReconciliationError('')
      return
    }
    let cancelled = false
    void api.get<{ actions: AmbiguousAction[] }>(`/api/v1/executions/${encodeURIComponent(selectedExecutionId)}/reconcile`)
      .then((response) => {
        if (cancelled) return
        if (!response.success) throw new Error(response.error || 'Unable to load provider reconciliation')
        setAmbiguousActions(response.data?.actions || [])
        setReconciliationError('')
      })
      .catch((error) => {
        if (cancelled) return
        const message = error instanceof ApiClientError && error.status === 403
          ? 'Provider reconciliation is available to organization owners and admins.'
          : error instanceof Error ? error.message : 'Unable to load provider reconciliation.'
        setAmbiguousActions([])
        setReconciliationError(message)
      })
    return () => { cancelled = true }
  }, [selectedExecutionId, execution?.status])

  const handleReconciliation = async (node: AmbiguousAction, decision: 'confirmed_succeeded' | 'confirmed_not_performed' | 'still_unknown') => {
    if (!execution) return
    let providerReference: string | undefined
    if (decision !== 'still_unknown') {
      const promptText = decision === 'confirmed_succeeded'
        ? 'Enter the provider reference confirming the action succeeded (message ID, request ID, etc.):'
        : 'Enter the provider reference or evidence confirming the action did not occur:'
      const entered = window.prompt(promptText)
      if (!entered?.trim()) return
      providerReference = entered.trim()
    }
    setReconcilingNode(node.nodeExecutionId)
    setReconciliationError('')
    setReconciliationNotice('')
    try {
      const response = await api.post<{ decision: string; ledger_rows_updated?: number; node_checkpoint_updated?: boolean }>(`/api/v1/executions/${encodeURIComponent(execution.id)}/reconcile`, {
        nodeExecutionId: node.nodeExecutionId,
        decision,
        ...(providerReference ? { providerReference } : {}),
      })
      if (!response.success) throw new Error(response.error || 'Unable to record reconciliation')
      const updatedRows = Number.isSafeInteger(response.data?.ledger_rows_updated) ? Number(response.data?.ledger_rows_updated) : 0
      if (decision === 'still_unknown') {
        setReconciliationNotice('The outcome remains unknown. No ledger entry was released or marked complete. Do not retry this action.')
      } else if (response.data?.node_checkpoint_updated && decision === 'confirmed_succeeded') {
        setReconciliationNotice('Confirmed succeeded. This node is now a completed checkpoint and will be carried forward by Resume. Full replay and any replay that would execute this action are blocked to prevent another send. The workflow was not resumed automatically.')
      } else if (response.data?.node_checkpoint_updated && decision === 'confirmed_not_performed') {
        setReconciliationNotice('Confirmed not performed. This node remains failed with a definitive outcome, so an explicit Resume can retry it. The workflow was not resumed automatically.')
      } else if (updatedRows > 0) {
        setReconciliationNotice(`Confirmed. ${updatedRows} matching ledger entr${updatedRows === 1 ? 'y was' : 'ies were'} updated. The workflow was not resumed.`)
      } else {
        setReconciliationNotice('The decision was recorded, but the node checkpoint was not updated. Keep the workflow stopped and investigate before retrying.')
      }
      const refreshed = await api.get<{ actions: AmbiguousAction[] }>(`/api/v1/executions/${encodeURIComponent(execution.id)}/reconcile`)
      if (refreshed.success) setAmbiguousActions(refreshed.data?.actions || [])
    } catch (error) {
      setReconciliationError(error instanceof Error ? error.message : 'Unable to record reconciliation')
    } finally {
      setReconcilingNode(null)
    }
  }

  if (!execution) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-center">
          <p className="text-sm text-slate-500">Execution not found.</p>
          <Button variant="outline" className="mt-4" onClick={goBack}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Go Back
          </Button>
        </div>
      </div>
    )
  }

  const statusCfg = EXECUTION_STATUS_CONFIG[execution.status]
  const isRunning = execution.status === 'running'

  const handleDiagnose = async () => {
    setIsDiagnosing(true)
    setDiagnosisError('')
    setDiagnosis(null)
    try {
      const response = await api.post<{ executionId: string; diagnosis: Record<string, unknown>; incident: { id: string }; applied: boolean; executionChanged: boolean }>('/api/v1/ai/executions/debug', { executionId: execution.id })
      if (!response.success || !response.data?.diagnosis || !response.data.incident?.id) throw new Error('Diagnosis or durable incident record was not returned')
      setDiagnosis(response.data.diagnosis)
      const history = await api.get<AiIncident[]>(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(execution.id)}`)
      if (!history.success) throw new Error(history.error || 'Diagnosis saved, but incident history could not be refreshed')
      setAiIncidents(history.data || [])
    } catch (error) {
      setDiagnosisError(error instanceof Error ? error.message : 'Unable to diagnose this execution')
    } finally {
      setIsDiagnosing(false)
    }
  }

  const refreshAiIncidents = async () => {
    if (!execution) return
    const response = await api.get<AiIncident[]>(`/api/v1/ai/executions/incidents?executionId=${encodeURIComponent(execution.id)}`)
    if (!response.success) throw new Error(response.error || 'Could not refresh incident history')
    setAiIncidents(response.data || [])
  }

  const handleAiIncidentReview = async (incident: AiIncident, status: 'approved' | 'rejected') => {
    if (!incident.proposalSha256 || incidentActionPending) return
    const noteInput = window.prompt(status === 'approved' ? 'Review note for approval (optional):' : 'Reason for rejecting this repair proposal (optional):')
    if (noteInput === null) return
    const note = noteInput.slice(0, 2000)
    setIncidentActionPending(incident.id)
    setIncidentError('')
    try {
      const response = await api.patch(`/api/v1/ai/executions/incidents/${encodeURIComponent(incident.id)}`, {
        status,
        proposalSha256: incident.proposalSha256,
        note,
      })
      if (!response.success) throw new Error(response.error || 'Could not record the repair decision')
      await refreshAiIncidents()
    } catch (error) {
      setIncidentError(error instanceof Error ? error.message : 'Could not record the repair decision')
      await refreshAiIncidents().catch(() => undefined)
    } finally {
      setIncidentActionPending(null)
    }
  }

  const handleApplyAiIncident = async (incident: AiIncident) => {
    if (!incident.proposalSha256 || incidentActionPending) return
    const confirmed = window.confirm('Apply this approved repair to the current workflow as a new version? Only the reviewed bounded retry or read-only HTTP timeout settings will be changed. Existing executions keep their saved workflow snapshot. If the workflow changed since diagnosis, the proposal will be marked stale and nothing will be applied.')
    if (!confirmed) return
    setIncidentActionPending(incident.id)
    setIncidentError('')
    try {
      const response = await api.post<{ version: number; status: string }>(`/api/v1/ai/executions/incidents/${encodeURIComponent(incident.id)}/apply`, {
        proposalSha256: incident.proposalSha256,
      })
      if (!response.success) throw new Error(response.error || 'Could not apply the approved repair')
      await refreshAiIncidents()
      await fetchExecutionById(execution.id)
    } catch (error) {
      setIncidentError(error instanceof Error ? error.message : 'Could not apply the approved repair')
      await refreshAiIncidents().catch(() => undefined)
    } finally {
      setIncidentActionPending(null)
    }
  }

  /**
   * Approve (if still pending), apply the reviewed repair as a new workflow version, then start a fresh run of
   * the repaired workflow with the failed run's trigger data. This is deliberately NOT a replay of the failed
   * run: a replay re-executes that run's saved snapshot, which is the broken definition, so the fix would never run.
   * Nothing is started unless the repair was applied. Owner and admin only (the same gate as the buttons).
   */
  const handleApproveFixAndReplay = async (incident: AiIncident) => {
    if (!execution || !incident.proposalSha256 || incidentActionPending) return
    const canContinue = incident.status === 'pending_review' || incident.status === 'approved' || incident.status === 'applied'
    if (!canContinue) return
    const confirmed = window.confirm(
      'Apply this repair to the workflow as a new version, then start a new run with the same trigger data?\n\n' +
      'The new run uses the repaired workflow. Repeating the run can repeat external actions such as sending messages, emails, or API changes. Continue only if repeating them is safe.\n\n' +
      'If the repair cannot be applied, no run starts.',
    )
    if (!confirmed) return
    setIncidentActionPending(incident.id)
    setIncidentError('')
    try {
      if (incident.status === 'pending_review') {
        const approval = await api.patch(`/api/v1/ai/executions/incidents/${encodeURIComponent(incident.id)}`, {
          status: 'approved',
          proposalSha256: incident.proposalSha256,
          note: 'Approved with Approve Fix & Replay',
        })
        if (!approval.success) throw new Error(approval.error || 'Could not record the repair approval. No run was started.')
      }
      if (incident.status !== 'applied') {
        const applied = await api.post<{ version: number; status: string }>(
          `/api/v1/ai/executions/incidents/${encodeURIComponent(incident.id)}/apply`,
          { proposalSha256: incident.proposalSha256 },
        )
        if (!applied.success) throw new Error(applied.error || 'Could not apply the approved repair. No run was started.')
      }
      await refreshAiIncidents()
      const { [TEST_MODELS_MARKER]: _marker, ...triggerData } = execution.triggerData ?? {}
      const started = await useAppStore.getState().runWorkflow(execution.workflowId, triggerData)
      if (!started) throw new Error('The repair was applied, but the new run could not start. Use Run to start it.')
    } catch (error) {
      setIncidentError(error instanceof Error ? error.message : 'Could not complete Approve Fix & Replay')
      await refreshAiIncidents().catch(() => undefined)
    } finally {
      setIncidentActionPending(null)
    }
  }

  const handleCancelExecutionTree = async () => {
    const isReconciliation = execution.status === 'timeout' || execution.status === 'cancelled'
    const prompt = isReconciliation
      ? 'Retry cancellation of any remaining descendant workflows? Completed or failed work is not replayed. In-flight provider actions remain marked outcome-unknown and must be reconciled before retry.'
      : 'Cancel this execution and all persisted nested child workflows? Any node already running may have committed an external side effect; its outcome will be marked unknown and must be reconciled before retry.'
    if (!window.confirm(prompt)) return
    setIsCancelling(true)
    setReplayError('')
    try {
      const response = await api.post<{ cancelled: boolean }>(`/api/v1/executions/${encodeURIComponent(execution.id)}/cancel`, {})
      // Two-step narrowing (the file's established pattern at lines 533/555/589):
      // a compound `!response.success || ...` condition does not narrow the
      // ApiResponse union to ApiError, so response.error would not type-check.
      if (!response.success) throw new Error(response.error || 'Unable to cancel the execution tree')
      if (response.data?.cancelled !== true) throw new Error('Unable to cancel the execution tree')
      await Promise.all([
        fetchExecutionById(execution.id),
        fetchNodeExecutions(execution.id),
        fetchExecutions(),
      ])
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Unable to cancel the execution tree')
    } finally {
      setIsCancelling(false)
    }
  }

  /** Release a debug run parked at a breakpoint; the paused step runs fresh. */
  const handleContinueBreakpoint = async () => {
    const confirmed = window.confirm(
      'Continue this debug run from the breakpoint? The paused step has not acted yet and runs once after the release. Any breakpoint later in the workflow pauses again.',
    )
    if (!confirmed) return
    setIsContinuing(true)
    setReplayError('')
    try {
      const response = await api.post<{ resumed: boolean }>(`/api/v1/executions/${encodeURIComponent(execution.id)}/continue`, {})
      if (!response.success) throw new Error(response.error || 'Unable to continue this run')
      await Promise.all([
        fetchExecutionById(execution.id),
        fetchNodeExecutions(execution.id),
        fetchExecutions(),
      ])
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Unable to continue this run')
    } finally {
      setIsContinuing(false)
    }
  }

  /** Continue from the failed step; steps that already succeeded are not run again. */
  const handleResume = async () => {
    const confirmed = window.confirm(
      'This starts a new run that keeps the results of every step that already succeeded and continues at the step that failed. Only the failed step and the steps after it run. The workflow as saved now is used.',
    )
    if (!confirmed) return
    setIsResuming(true)
    setReplayError('')
    try {
      const response = await api.post<{ executionId: string }>(`/api/v1/executions/${encodeURIComponent(execution.id)}/resume`, {})
      if (!response.success) throw new Error(response.error || 'Unable to resume this execution')
      const resumedId = response.data?.executionId
      if (!resumedId) throw new Error('Resume request returned no execution ID')
      await fetchExecutions()
      selectExecution(resumedId)
      await Promise.all([fetchExecutionById(resumedId), fetchNodeExecutions(resumedId)])
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Unable to resume this execution')
    } finally {
      setIsResuming(false)
    }
  }

  /** Run again from a chosen step; its upstream keeps the recorded results. */
  const handleReplayFromStep = async (nodeId: string) => {
    const confirmed = window.confirm(
      `This starts a new run from "${nodeId}". Steps before it keep their recorded results (they are not run again), while this step and everything after it run again using the workflow as saved now. Confirm that repeating the later steps' external actions is safe.`,
    )
    if (!confirmed) return
    setStepReplayNodeId(nodeId)
    setReplayError('')
    try {
      const response = await api.post<{ executionId: string; fromNodeId: string }>(
        `/api/v1/executions/${encodeURIComponent(execution.id)}/replay-step`,
        { fromNodeId: nodeId, confirmSideEffects: true },
      )
      if (!response.success) {
        throw new Error(response.error || 'Unable to replay from this step')
      }
      const replayedId = response.data?.executionId
      if (!replayedId) throw new Error('Replay request returned no execution ID')
      await fetchExecutions()
      selectExecution(replayedId)
      await Promise.all([fetchExecutionById(replayedId), fetchNodeExecutions(replayedId)])
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Unable to replay from this step')
    } finally {
      setStepReplayNodeId(null)
    }
  }

  const handleRerunOnRealModels = async () => {
    if (!execution) return
    const { [TEST_MODELS_MARKER]: _marker, ...triggerData } = execution.triggerData ?? {}
    setReplayError('')
    const started = await useAppStore.getState().runWorkflow(execution.workflowId, triggerData)
    if (!started) setReplayError('Could not start the run on real models.')
  }

  const handleReplay = async () => {
    const confirmed = window.confirm(
      'This starts a new workflow execution from the saved snapshot. It can repeat external actions such as sending messages, emails, or making API changes. Confirm that repeating those actions is safe before continuing.',
    )
    if (!confirmed) return
    setIsReplaying(true)
    setReplayError('')
    try {
      const replayRequestKey = fullReplayRequestKeyRef.current || crypto.randomUUID()
      fullReplayRequestKeyRef.current = replayRequestKey
      const response = await api.post<{ executionId: string }>(
        `/api/v1/executions/${encodeURIComponent(execution.id)}/replay`,
        { confirmSideEffects: true },
        { headers: { 'Idempotency-Key': replayRequestKey } },
      )
      if (!response.success) {
        throw new Error(response.error || 'Unable to replay the recorded workflow snapshot')
      }
      const replayPayload = response.data
      if (!replayPayload?.executionId) throw new Error('Replay request returned no execution ID')
      const replayedExecutionId = replayPayload.executionId
      fullReplayRequestKeyRef.current = null
      await fetchExecutions()
      selectExecution(replayedExecutionId)
      await Promise.all([
        fetchExecutionById(replayedExecutionId),
        fetchNodeExecutions(replayedExecutionId),
      ])
    } catch (error) {
      setReplayError(error instanceof Error ? error.message : 'Unable to replay this execution')
    } finally {
      setIsReplaying(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-3 sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            onClick={goBack}
            className="shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="truncate font-mono text-sm text-slate-500">
              {execution.id}
            </span>
            <Badge
              variant="outline"
              className={`shrink-0 text-xs ${statusCfg.bgClass}`}
            >
              <span className="mr-1.5">
                {statusCfg.icon}
              </span>
              {statusCfg.label}
              {isRunning && (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-teal-500" />
              )}
            </Badge>
            {execution.durationMs !== null && (
              <span className="shrink-0 font-mono text-xs text-slate-500">
                {formatDuration(execution.durationMs)}
              </span>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => void refreshExecution()}
            disabled={isRefreshing}
            aria-label="Refresh execution details"
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
          {['pending', 'running', 'waiting', 'timeout', 'cancelled'].includes(execution.status) && (
            <Button
              size="sm"
              variant="outline"
              className="shrink-0 border-rose-200 text-rose-700 hover:bg-rose-50"
              data-testid="cancel-execution-tree"
              onClick={() => void handleCancelExecutionTree()}
              disabled={isCancelling}
              title="Cancel or reconcile all nested child workflows"
            >
              {isCancelling ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <XCircle className="mr-1.5 h-3.5 w-3.5" />}
              {isCancelling ? 'Cancelling…' : execution.status === 'timeout' || execution.status === 'cancelled' ? 'Reconcile descendants' : 'Cancel run'}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={handleDiagnose}
            disabled={isDiagnosing}
          >
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            {isDiagnosing ? 'Diagnosing…' : 'AI Diagnose'}
          </Button>
          {execution.status === 'failed' && (
            <Button
              size="sm"
              className="shrink-0 bg-indigo-600 text-white hover:bg-indigo-700"
              data-testid="resume-from-failed"
              onClick={() => void handleResume()}
              disabled={isResuming || isReplaying}
              title="Continue from the failed step without repeating steps that already succeeded"
            >
              {isResuming ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
              {isResuming ? 'Resuming…' : 'Resume from failed step'}
            </Button>
          )}
          {execution.status === 'waiting' && execution.waitKind === 'breakpoint' && (
            <Button
              size="sm"
              className="shrink-0 bg-emerald-600 text-white hover:bg-emerald-700"
              data-testid="continue-breakpoint"
              onClick={() => void handleContinueBreakpoint()}
              disabled={isContinuing || isReplaying || isResuming}
              title="Run the paused step once and continue the debug run"
            >
              {isContinuing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
              {isContinuing ? 'Continuing…' : 'Continue from breakpoint'}
            </Button>
          )}
          <Button
            size="sm"
            className="shrink-0 bg-emerald-600 text-white hover:bg-emerald-700"
            onClick={() => void handleReplay()}
            disabled={isReplaying || isResuming}
          >
            {isReplaying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
            {isReplaying ? 'Starting new run…' : 'Run snapshot again'}
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
        {execution.triggerData?.[TEST_MODELS_MARKER] === true && (
          <div data-testid="test-models-banner" className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <span>This was a test run. AI steps used each provider's Fast model, so answers may be weaker than a real run.</span>
            <Button size="sm" variant="outline" className="border-amber-300" disabled={isReplaying || isResuming} onClick={() => void handleRerunOnRealModels()}>
              <Play className="mr-1.5 h-3.5 w-3.5" /> Re-run on real models
            </Button>
          </div>
        )}
        {replayError && <div role="alert" className="mb-6 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{replayError}</div>}

        {/* Summary Card */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
        >
          <Card className="mb-8">
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-semibold text-slate-900">
                {execution.workflow?.name || 'Unknown Workflow'}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {execution.replayOf && (
                <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
                  <span className="text-slate-600">{execution.triggeredBy === 'retry' ? 'Retry of' : 'Replay of'}</span>
                  <code className="font-mono text-xs text-slate-800">{execution.replayOf}</code>
                  <Button size="sm" variant="outline" onClick={() => { const sourceExecutionId = execution.replayOf; if (!sourceExecutionId) return; selectExecution(sourceExecutionId); void Promise.all([fetchExecutionById(sourceExecutionId), fetchNodeExecutions(sourceExecutionId)]) }}>View source run</Button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                <SummaryItem
                  label="Triggered By"
                  value={execution.triggeredBy}
                  capitalize
                />
                <SummaryItem
                  label="Started"
                  value={
                    execution.startedAt
                      ? formatDistanceToNow(new Date(execution.startedAt), {
                          addSuffix: true,
                        })
                      : '—'
                  }
                />
                <SummaryItem
                  label="Finished"
                  value={
                    execution.finishedAt
                      ? formatDistanceToNow(new Date(execution.finishedAt), {
                          addSuffix: true,
                        })
                      : '—'
                  }
                />
                <SummaryItem
                  label="Duration"
                  value={formatDuration(execution.durationMs)}
                  mono
                />
                <SummaryItem
                  label="Nodes"
                  value={String(nodeExecs.length)}
                />
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {(execution.status === 'failed' && (ambiguousActions.length > 0 || reconciliationError)) && (
          <Card className="mb-6 border-amber-300 bg-amber-50/70">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base text-amber-950">
                <AlertTriangle className="h-4 w-4" /> Provider outcome reconciliation
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p className="text-amber-900">An external action may have succeeded even though LaylaFlow did not receive a definitive response. Verify the provider's own records before making a final decision. Recording a decision does not resume or replay this workflow.</p>
              {reconciliationError && <p role="alert" className="text-rose-700">{reconciliationError}</p>}
              {reconciliationNotice && <p role="status" className="rounded-md border border-amber-200 bg-white px-3 py-2 text-xs text-amber-900">{reconciliationNotice}</p>}
              {ambiguousActions.map((action) => {
                const finalized = ['confirmed_succeeded', 'confirmed_not_performed'].includes(action.reconciliationStatus)
                return (
                  <div key={action.nodeExecutionId} className="rounded-lg border border-amber-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900">{action.nodeId} <span className="font-normal text-slate-500">({action.nodeType})</span></p>
                        <p className="mt-1 text-xs text-slate-600">{action.errorCode} · Status: {action.reconciliationStatus}</p>
                      </div>
                      {reconcilingNode === action.nodeExecutionId && <Loader2 className="h-4 w-4 animate-spin text-amber-700" />}
                    </div>
                    {action.history.length > 0 && <div className="mt-2 space-y-1 text-xs text-slate-600">{action.history.map((event, index) => <p key={`${event.created_at}-${index}`}>{event.created_at}: {event.decision}{event.provider_reference ? ` · Ref ${event.provider_reference}` : ''}</p>)}</div>}
                    {!finalized && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" disabled={Boolean(reconcilingNode)} onClick={() => void handleReconciliation(action, 'confirmed_succeeded')}>Confirmed succeeded</Button>
                        <Button size="sm" variant="outline" disabled={Boolean(reconcilingNode)} onClick={() => void handleReconciliation(action, 'confirmed_not_performed')}>Confirmed not performed</Button>
                        <Button size="sm" variant="ghost" disabled={Boolean(reconcilingNode)} onClick={() => void handleReconciliation(action, 'still_unknown')}>Still unknown</Button>
                      </div>
                    )}
                  </div>
                )
              })}
            </CardContent>
          </Card>
        )}

        {/* Run evaluation (Play 3): additive evidence card over GET /executions/[id]/eval. */}
        {!isRunning && selectedExecutionId && <RunEvalCard executionId={selectedExecutionId} />}

        {(diagnosisError || diagnosis) && (
          <Card className="mb-6 border-violet-200 bg-violet-50/60">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base text-violet-950">
                <Sparkles className="h-4 w-4" /> AI execution diagnosis
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {diagnosisError && <p role="alert" className="text-rose-700">{diagnosisError}</p>}
              {diagnosis && (
                <>
                  <p className="font-medium text-slate-900">{String(diagnosis.summary || 'No summary provided.')}</p>
                  <p className="text-slate-700"><span className="font-medium">Likely cause: </span>{String(diagnosis.likelyCause || 'Insufficient evidence.')}</p>
                  <p className="text-xs text-slate-500">Confidence: {String(diagnosis.confidence || 'low')} · Advisory only — no workflow changes were applied.</p>
                  <div className="rounded-lg border border-violet-200 bg-white px-3 py-2 text-xs text-slate-700">
                    <span className="font-semibold">Retry assessment: </span>
                    {diagnosis.safeToRetry === true ? 'The model considers a retry potentially safe.' : 'The model does not recommend retrying based on the supplied evidence.'}
                    {' '}This is not an execution permission. LaylaFlow’s runtime side-effect, reconciliation and retry guards remain authoritative.
                  </div>
                  {Array.isArray(diagnosis.findings) && diagnosis.findings.length > 0 && (
                    <div>
                      <h3 className="mb-1 font-semibold text-slate-800">Findings</h3>
                      <ul className="list-disc space-y-1 pl-5">
                        {diagnosis.findings.map((item, index) => {
                          const finding = item && typeof item === 'object' ? item as Record<string, unknown> : {}
                          const nodeId = typeof finding.nodeId === 'string' ? finding.nodeId : ''
                          return <li key={index}>
                            <span className="font-medium">{String(finding.title || 'Finding')}:</span> {String(finding.explanation || '')}
                            {nodeId && <button type="button" className="ml-2 text-xs font-medium text-violet-700 underline underline-offset-2 hover:text-violet-900" onClick={() => { setNodeSearch(nodeId); setNodeStatusFilter('all') }}>Focus {nodeId} in timeline</button>}
                          </li>
                        })}
                      </ul>
                    </div>
                  )}
                  {Array.isArray(diagnosis.suggestedFixes) && diagnosis.suggestedFixes.length > 0 && (
                    <div>
                      <h3 className="mb-1 font-semibold text-slate-800">Suggested fixes to review</h3>
                      <ul className="list-disc space-y-2 pl-5">
                        {diagnosis.suggestedFixes.map((item, index) => {
                          const fix = item && typeof item === 'object' ? item as Record<string, unknown> : {}
                          const steps = Array.isArray(fix.steps) ? fix.steps.map(String) : []
                          const nodeId = typeof fix.nodeId === 'string' ? fix.nodeId : ''
                          return <li key={index}>
                            <span className="font-medium">{String(fix.title || 'Suggested fix')}</span>
                            {nodeId && <button type="button" className="ml-2 text-xs font-medium text-violet-700 underline underline-offset-2 hover:text-violet-900" onClick={() => { setNodeSearch(nodeId); setNodeStatusFilter('all') }}>Focus {nodeId} in timeline</button>}
                            {steps.length > 0 && <ol className="list-decimal pl-5">{steps.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}</ol>}
                            <p className="mt-1 text-xs text-slate-500">Human review required. No automatic workflow edits or retries are performed.</p>
                          </li>
                        })}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        {(aiIncidents.length > 0 || incidentError) && (
          <Card className="mb-6 border-indigo-200 bg-indigo-50/40">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base text-indigo-950">
                <ShieldCheck className="h-4 w-4" /> Incident history and repair approvals
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {incidentError && <p role="alert" className="text-sm text-rose-700">{incidentError}</p>}
              {aiIncidents.map(incident => (
                <div key={incident.id} className="rounded-lg border border-indigo-100 bg-white p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">Diagnosis {incident.id.slice(0, 8)}</p>
                      <p className="text-xs text-slate-500">{new Date(incident.createdAt).toLocaleString()} · Base workflow version {incident.baseWorkflowVersion}</p>
                    </div>
                    <Badge variant="outline">{incident.status.replace('_', ' ')}</Badge>
                  </div>
                  <p className="mt-2 text-sm text-slate-700">{String(incident.diagnosis?.summary || 'No summary recorded.')}</p>
                  {incident.proposalDiff.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Proposed workflow diff — bounded execution settings only</p>
                      {incident.proposalDiff.map((change, index) => (
                        <div key={index} className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                          <p className="font-mono text-xs text-slate-800">{change.nodeId}.{change.path}</p>
                          <p className="mt-1 text-slate-700">{change.path === 'data.timeout' ? 'timeout (ms)' : 'maxRetries'}: <span className="font-semibold">{String(change.before)}</span> → <span className="font-semibold">{String(change.after)}</span></p>
                          <p className="mt-1 text-xs text-slate-600">{change.rationale}</p>
                          <button type="button" className="mt-1 text-xs font-medium text-indigo-700 underline underline-offset-2" onClick={() => { setNodeSearch(change.nodeId); setNodeStatusFilter('all') }}>Focus node in timeline</button>
                        </div>
                      ))}
                      {incident.reviewedBy && <p className="text-xs text-slate-600">Reviewed by {incident.reviewedBy.slice(0, 8)}{incident.selfApproved ? ' (sole owner self-approval)' : ''} · {incident.reviewedAt ? new Date(incident.reviewedAt).toLocaleString() : 'review time unavailable'}</p>}
                      {incident.reviewNote && <p className="text-xs text-slate-600">Review note: {incident.reviewNote}</p>}
                      {incident.appliedBy && <p className="text-xs text-slate-600">Applied by {incident.appliedBy.slice(0, 8)}</p>}
                      {incident.appliedVersion && <p className="text-xs font-medium text-emerald-700">Applied as workflow version {incident.appliedVersion}. New runs use this version; this execution remains unchanged.</p>}
                      {incident.outcomeStatus && (
                        <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
                          <p className="font-semibold text-slate-800">Repair outcome: {incident.outcomeStatus.replace(/_/g, ' ')}</p>
                          {incident.outcomeRecordedAt && <p className="mt-1 text-slate-500">Recorded {new Date(incident.outcomeRecordedAt).toLocaleString()}</p>}
                          {incident.outcomeExecutionId && (
                            <Button size="sm" variant="outline" className="mt-2" onClick={() => {
                              const verificationId = incident.outcomeExecutionId
                              if (!verificationId) return
                              selectExecution(verificationId)
                              void Promise.all([fetchExecutionById(verificationId), fetchNodeExecutions(verificationId)])
                            }}>Open verification execution</Button>
                          )}
                        </div>
                      )}
                      {canReviewAiIncidents && incident.status === 'pending_review' && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button size="sm" disabled={Boolean(incidentActionPending)} onClick={() => void handleApproveFixAndReplay(incident)}>{incidentActionPending === incident.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}Approve Fix & Replay</Button>
                          <Button size="sm" variant="outline" disabled={Boolean(incidentActionPending)} onClick={() => void handleAiIncidentReview(incident, 'approved')}><CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />Approve proposal</Button>
                          <Button size="sm" variant="outline" disabled={Boolean(incidentActionPending)} onClick={() => void handleAiIncidentReview(incident, 'rejected')}><XCircle className="mr-1.5 h-3.5 w-3.5" />Reject</Button>
                        </div>
                      )}
                      {canReviewAiIncidents && incident.status === 'approved' && (
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" disabled={Boolean(incidentActionPending)} onClick={() => void handleApproveFixAndReplay(incident)}>{incidentActionPending === incident.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}Apply Fix & Replay</Button>
                          <Button size="sm" variant="outline" disabled={Boolean(incidentActionPending)} onClick={() => void handleApplyAiIncident(incident)}><Play className="mr-1.5 h-3.5 w-3.5" />Apply approved repair</Button>
                        </div>
                      )}
                      {incident.status === 'stale' && <p className="text-xs text-amber-700">The workflow changed after diagnosis. This proposal cannot be applied; run a fresh diagnosis.</p>}
                      {incident.status === 'expired' && <p className="text-xs text-amber-700">The seven-day review window expired. Run a fresh diagnosis to create a current proposal.</p>}
                      {incident.status === 'rejected' && <p className="text-xs text-slate-600">This repair proposal was rejected. No workflow changes were applied.</p>}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-slate-500">No safe, bounded workflow diff was generated. Advisory remediation steps remain available above; no workflow mutation is pending.</p>
                  )}
                  {incident.events.length > 0 && (
                    <details className="mt-3">
                      <summary className="cursor-pointer text-xs font-medium text-slate-600">Audit events ({incident.events.length})</summary>
                      <ol className="mt-2 space-y-1 text-xs text-slate-500">
                        {incident.events.map(event => <li key={event.id}>{new Date(event.createdAt).toLocaleString()} · {event.eventType.replace(/_/g, ' ')}{event.actorId ? ` · ${event.actorId.slice(0, 8)}` : ''}</li>)}
                      </ol>
                    </details>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Running Indicator */}
        {isRunning && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="mb-6 flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5"
          >
            <Zap className="h-4 w-4 animate-pulse text-teal-600" />
            <span className="text-sm font-medium text-teal-700">
              Execution is currently running on node{' '}
              <span className="font-mono font-semibold">
                {execution.currentNodeId || '...'}
              </span>
            </span>
          </motion.div>
        )}

        {/* Timeline Section */}
        <div className="mb-8">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wider text-slate-500">
            Node Execution Timeline
          </h2>
          {parallelRunSummary.waves > 0 && (
            <div data-testid="parallel-execution-summary" className="mb-4 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-3">
              <p className="text-sm font-semibold text-indigo-900">
                Deterministic parallel fan-out · {parallelRunSummary.waves} wave{parallelRunSummary.waves === 1 ? '' : 's'}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-indigo-800">
                Up to {parallelRunSummary.maxConcurrent} independent pure nodes overlapped. Their results are checkpointed in stable node-ID order; provider writes, waits, approvals and nested workflows remain sequential.
              </p>
            </div>
          )}

          {nodeExecs.length > 0 && (
            <div className="mb-4 flex flex-col gap-2 sm:flex-row">
              <input
                type="search"
                value={nodeSearch}
                onChange={(event) => setNodeSearch(event.target.value)}
                placeholder="Find node, type, or error…"
                aria-label="Search node executions"
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
              />
              <select
                value={nodeStatusFilter}
                onChange={(event) => setNodeStatusFilter(event.target.value as 'all' | NodeExecutionStatus)}
                aria-label="Filter node executions by status"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
              >
                <option value="all">All statuses ({nodeExecs.length})</option>
                <option value="success">Succeeded</option>
                <option value="error">Failed</option>
                <option value="running">Running</option>
                <option value="waiting">Waiting</option>
                <option value="pending">Pending</option>
                <option value="skipped">Skipped</option>
                <option value="timeout">Timed out</option>
              </select>
            </div>
          )}

          {filteredNodeExecs.length > 0 && replayNode && (
            <Card className="mb-5 border-teal-200 bg-white shadow-sm">
              <CardContent className="space-y-4 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">Recorded execution replay</p>
                    <p className="mt-1 text-sm text-slate-600">Inspect persisted checkpoints in execution order. This never re-runs nodes or repeats external side effects.</p>
                  </div>
                  <Badge variant="outline" className="border-teal-200 bg-teal-50 text-teal-800">Step {replayIndex + 1} of {filteredNodeExecs.length}</Badge>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, filteredNodeExecs.length - 1)}
                  step={1}
                  value={Math.min(replayIndex, filteredNodeExecs.length - 1)}
                  onChange={(event) => { setIsReplayPlaying(false); setReplayIndex(Number(event.target.value)) }}
                  aria-label="Choose recorded execution step"
                  className="w-full accent-teal-600"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => { setIsReplayPlaying(false); setReplayIndex(0) }} disabled={replayIndex === 0} aria-label="Go to first step"><SkipBack className="h-4 w-4" /></Button>
                  <Button size="sm" variant="outline" onClick={() => { setIsReplayPlaying(false); setReplayIndex((i) => Math.max(0, i - 1)) }} disabled={replayIndex === 0}>Previous</Button>
                  <Button size="sm" onClick={() => { if (replayIndex >= filteredNodeExecs.length - 1) setReplayIndex(0); setIsReplayPlaying((playing) => !playing) }} disabled={filteredNodeExecs.length < 2} className="bg-teal-600 text-white hover:bg-teal-700">
                    {isReplayPlaying ? <><Pause className="mr-1.5 h-4 w-4" />Pause</> : <><Play className="mr-1.5 h-4 w-4" />Play steps</>}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => { setIsReplayPlaying(false); setReplayIndex((i) => Math.min(filteredNodeExecs.length - 1, i + 1)) }} disabled={replayIndex >= filteredNodeExecs.length - 1}>Next</Button>
                  <Button size="sm" variant="outline" onClick={() => { setIsReplayPlaying(false); setReplayIndex(filteredNodeExecs.length - 1) }} disabled={replayIndex >= filteredNodeExecs.length - 1} aria-label="Go to last step"><SkipForward className="h-4 w-4" /></Button>
                  <span className="ml-auto text-xs text-slate-500">Keyboard: ← / → step · Space play/pause</span>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${NODE_STATUS_DOT[replayNode.status]}`} /><span className="font-mono text-sm font-semibold text-slate-900">{replayNode.nodeId}</span><Badge variant="outline">{NODE_TYPE_LABELS[replayNode.nodeType] || replayNode.nodeType}</Badge></div>
                    <Badge variant="outline" className={NODE_STATUS_BADGE[replayNode.status]}>{replayNode.status}</Badge>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-slate-500 sm:grid-cols-4">
                    <span>Started: {formatTime(replayNode.startedAt)}</span><span>Finished: {formatTime(replayNode.finishedAt)}</span><span>Duration: {formatDuration(replayNode.durationMs)}</span><span>Retries: {replayNode.retryCount}/{replayNode.maxRetries}</span>
                  </div>
                  {(replayNode.nodeType === 'condition' || replayNode.nodeType === 'router') && (replayNode.output.branch !== undefined || replayNode.output.route !== undefined) && (
                    <div className="mt-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm">
                      <p className="text-xs font-semibold uppercase tracking-wider text-indigo-700">Recorded branch decision</p>
                      <p className="mt-1 font-mono font-semibold text-indigo-950">{String(replayNode.output.branch ?? replayNode.output.route)}</p>
                      <p className="mt-1 text-xs text-indigo-800">Read from the persisted node output; no condition is re-evaluated during inspection.</p>
                    </div>
                  )}
                  {replayNode.status === 'skipped' && replayNode.error && (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Why this step was skipped</p>
                      <p className="mt-1 text-slate-800">{replayNode.error.message || replayNode.error.code || 'This node was not selected for execution.'}</p>
                      {Boolean(replayNode.error.sourceNodeId) && <p className="mt-1 text-xs text-slate-500">Upstream node: {String(replayNode.error.sourceNodeId)}</p>}
                      {replayNode.error.selectedBranch !== undefined && <p className="mt-1 text-xs text-slate-500">Selected branch: {String(replayNode.error.selectedBranch || '(none)')} · Skipped handle: {String(replayNode.error.skippedHandle ?? '(default)')}</p>}
                    </div>
                  )}
                  <div className="mt-4 grid gap-3 lg:grid-cols-2">
                    <JsonBlock data={replayNode.input} label="Recorded input" />
                    <JsonBlock data={replayNode.output} label="Recorded output" />
                  </div>
                  {replayNode.error && ['EXECUTION_OUTCOME_UNKNOWN', 'WORKER_CRASH_DURING_NODE', 'PROVIDER_OUTCOME_UNKNOWN'].includes(String(replayNode.error.code || '')) && (
                    <div role="status" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                      <p className="font-semibold">Interrupted action — provider outcome must be verified</p>
                      <p className="mt-1">This attempt may have stopped after an external request began. Inspection will not retry it. Reconcile the provider outcome before starting another execution.</p>
                    </div>
                  )}
                  {replayNode.error && replayNode.status !== 'skipped' && <div className="mt-3"><ErrorBlock error={replayNode.error} /></div>}
                </div>
              </CardContent>
            </Card>
          )}

          {nodeExecs.length === 0 ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="rounded-xl border border-dashed border-slate-300 bg-white py-12 text-center"
            >
              <p className="text-sm text-slate-500">
                No node execution data available.
              </p>
            </motion.div>
          ) : (
            <div>
              {filteredNodeExecs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
                  No node executions match the current search and status filter.
                  <button type="button" className="ml-1 font-medium text-teal-700 hover:underline" onClick={() => { setNodeSearch(''); setNodeStatusFilter('all') }}>Clear filters</button>
                </div>
              ) : filteredNodeExecs.map((ne, i) => (
                <TimelineItem
                  key={ne.id}
                  nodeExec={ne}
                  index={i}
                  isLast={i === filteredNodeExecs.length - 1}
                  onRunFromStep={execution && ['failed', 'timeout'].includes(execution.status) ? handleReplayFromStep : undefined}
                  runFromStepPending={stepReplayNodeId}
                />
              ))}
            </div>
          )}
        </div>

        <Separator className="mb-8" />

        {/* Raw Logs Toggle */}
        <div className="mb-8">
          <Button
            variant="outline"
            onClick={() => setShowRawLogs(!showRawLogs)}
            className="w-full justify-between sm:w-auto"
          >
            <span className="flex items-center gap-2">
              <FileJson className="h-4 w-4" />
              Raw Execution Logs
            </span>
            {showRawLogs ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </Button>

          <AnimatePresence>
            {showRawLogs && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.3 }}
                className="mt-4 overflow-hidden"
              >
                <Card>
                  <CardContent className="p-4">
                    <pre className="max-h-96 overflow-auto rounded-lg bg-slate-800 p-4 text-xs leading-relaxed text-slate-200">
                      <code className="font-mono">
                        {JSON.stringify(
                          {
                            execution: {
                              ...execution,
                              workflow: execution.workflow?.name || null,
                            },
                            nodeExecutions: nodeExecs,
                          },
                          null,
                          2
                        )}
                      </code>
                    </pre>
                  </CardContent>
                </Card>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </main>
    </div>
  )
}

// ---- Summary Item Helper ----

function SummaryItem({
  label,
  value,
  mono,
  capitalize,
}: {
  label: string
  value: string
  mono?: boolean
  capitalize?: boolean
}) {
  return (
    <div>
      <p className="text-xs text-slate-400">{label}</p>
      <p
        className={`mt-0.5 text-sm font-medium text-slate-800 ${
          mono ? 'font-mono' : ''
        } ${capitalize ? 'capitalize' : ''}`}
      >
        {value}
      </p>
    </div>
  )
}
