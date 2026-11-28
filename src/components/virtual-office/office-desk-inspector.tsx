'use client'

/**
 * Office Desk Inspector — the plain-English X-Ray from the Virtual Office
 * blueprint (killer feature #2): click any agent or node and see
 *
 *   1. What Went In         — the exact input the step received
 *   2. Thought Process      — the agent's recorded decision trail (tool calls,
 *                             outcomes, durations, token spend). Raw prompts and
 *                             arguments are deliberately never recorded; what IS
 *                             recorded is rendered here.
 *   3. What Came Out        — the produced result (final answer, payload)
 *
 * with a "{ } Raw JSON" toggle for the full underlying payload on every tab.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Badge } from '@/components/ui/badge'
import { Loader2, RefreshCw, X } from 'lucide-react'

export interface InspectorRunStep {
  nodeId: string
  nodeType: string
  status: string
  input?: unknown
  output?: unknown
  errorCode?: string | null
  errorMessage?: string | null
  startedAt?: string | null
  finishedAt?: string | null
}

interface InspectorRun {
  id: string
  status: string
  workflowName?: string
  triggerType?: string
  steps: InspectorRunStep[]
}

interface AgentTraceEntry {
  name?: string
  tool?: string
  status?: string
  durationMs?: number
  integration?: string
  operation?: string
  errorCode?: string | null
}

interface AgentRunRecord {
  id: string
  model?: string
  provider?: string
  status?: string
  totalTokens?: number
  toolCount?: number
  trace?: { steps?: Array<Record<string, unknown>>; stopReason?: string } | null
  toolActions?: AgentTraceEntry[]
}

const TABS = ['What Went In', 'Thought Process', 'What Came Out'] as const
type Tab = typeof TABS[number]

function pretty(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2)
    } catch {
      return value
    }
  }
  try { return JSON.stringify(value, null, 2) } catch { return String(value) }
}

const STATUS_STYLES: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  failed: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  running: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  waiting_approval: 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300',
  skipped: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
}

function NodeBadge({ step }: { step: InspectorRunStep }) {
  return (
    <Badge className={`text-[11px] ${STATUS_STYLES[step.status] || STATUS_STYLES.skipped}`}>
      {step.status.replace(/_/g, ' ')}
    </Badge>
  )
}

function isAgentStep(step: InspectorRunStep): boolean {
  return ['ai_agent', 'ai_assistant', 'classifier'].includes(step.nodeType)
}

function extractAgentRunId(step: InspectorRunStep): string | null {
  const output = step.output
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const runId = (output as Record<string, unknown>).runId
    if (typeof runId === 'string' && runId.length > 0) return runId
  }
  return null
}

export function OfficeDeskInspector({
  runId,
  open,
  onClose,
  accentLabel,
}: {
  runId: string | null
  open: boolean
  onClose: () => void
  accentLabel?: string
}) {
  const [tab, setTab] = useState<Tab>('What Went In')
  const [run, setRun] = useState<InspectorRun | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rawJson, setRawJson] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [agentRecord, setAgentRecord] = useState<AgentRunRecord | null>(null)
  const [agentLoading, setAgentLoading] = useState(false)

  const loadRun = useCallback(async (targetRunId: string) => {
    setLoading(true)
    setError(null)
    try {
      const result = await api.get<{ run: InspectorRun; steps?: InspectorRunStep[] }>(`/api/v1/virtual-office/runs/${encodeURIComponent(targetRunId)}`)
      if (!result.success || !result.data) throw new Error(result.success ? 'Empty run response' : result.error)
      const payload = result.data
      setRun({ ...(payload.run as InspectorRun), steps: (payload.run as InspectorRun)?.steps || payload.steps || [] })
    } catch {
      setError('Could not load the run detail for this desk.')
      setRun(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open || !runId) return
    setTab('What Went In')
    setSelectedNodeId(null)
    setRawJson(false)
    setAgentRecord(null)
    void loadRun(runId)
  }, [open, runId, loadRun])

  // Poll while the run is still in flight.
  useEffect(() => {
    if (!open || !runId || !run) return
    if (!['queued', 'running', 'waiting_approval'].includes(run.status)) return
    const timer = setInterval(() => { void loadRun(runId) }, 5000)
    return () => clearInterval(timer)
  }, [open, runId, run?.status, loadRun])

  const steps = useMemo(() => run?.steps || [], [run])
  const selectedStep = useMemo(() => {
    if (selectedNodeId) {
      const found = steps.find(step => step.nodeId === selectedNodeId)
      if (found) return found
    }
    return steps.find(step => step.status === 'running')
      || steps.find(step => step.status === 'failed')
      || steps.find(step => isAgentStep(step))
      || steps[0]
      || null
  }, [steps, selectedNodeId])

  // Load the agent's recorded decision trail for AI steps.
  useEffect(() => {
    setAgentRecord(null)
    if (!open || !selectedStep || !isAgentStep(selectedStep)) return
    const agentRunId = extractAgentRunId(selectedStep)
    if (!agentRunId) return
    let cancelled = false
    setAgentLoading(true)
    void (async () => {
      try {
        const result = await api.get<AgentRunRecord[]>('/api/v1/ai/agent/runs')
        if (!result.success || !result.data) throw new Error(result.success ? 'Empty agent history' : result.error)
        const rows = Array.isArray(result.data)
          ? result.data
          : (result.data as unknown as { runs?: AgentRunRecord[] }).runs || []
        if (!cancelled) setAgentRecord(rows.find(entry => entry?.id === agentRunId) || null)
      } catch {
        if (!cancelled) setAgentRecord(null)
      } finally {
        if (!cancelled) setAgentLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [open, selectedStep])

  if (!open) return null

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border bg-background">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{accentLabel || 'Desk Inspector'}</p>
          <p className="text-xs text-muted-foreground">Plain-English X-Ray · run {runId?.slice(0, 16)}…</p>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Refresh run detail" onClick={() => runId && void loadRun(runId)}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Close inspector" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="flex gap-1 border-b px-3 pt-2">
        {TABS.map(entry => (
          <button
            key={entry}
            type="button"
            onClick={() => setTab(entry)}
            className={`rounded-t-md px-3 py-2 text-xs font-medium transition-colors ${
              tab === entry ? 'border-b-2 border-primary text-primary' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {entry}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setRawJson(previous => !previous)}
          className={`ml-auto mb-1 rounded-md border px-2 py-1 text-[11px] font-mono transition-colors ${
            rawJson ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'
          }`}
          aria-pressed={rawJson}
        >
          {'{ } Raw JSON'}
        </button>
      </div>

      {loading && !run ? (
        <div className="flex flex-1 items-center justify-center py-12 text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading run detail…
        </div>
      ) : error && !run ? (
        <div className="flex-1 px-4 py-6 text-sm text-red-600">{error}</div>
      ) : !steps.length ? (
        <div className="flex-1 px-4 py-6 text-sm text-muted-foreground">This run has not started any nodes yet.</div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <ScrollArea className="max-h-24 border-b">
            <div className="flex flex-wrap gap-1 p-2">
              {steps.map(step => (
                <button
                  key={step.nodeId}
                  type="button"
                  onClick={() => setSelectedNodeId(step.nodeId)}
                  className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    selectedStep?.nodeId === step.nodeId ? 'border-primary bg-primary/10' : 'hover:bg-muted'
                  }`}
                >
                  <span className="max-w-40 truncate font-medium">{step.nodeType.replace(/_/g, ' ')}</span>
                  <span className={`h-1.5 w-1.5 rounded-full ${
                    step.status === 'succeeded' ? 'bg-emerald-500'
                      : step.status === 'failed' ? 'bg-red-500'
                      : step.status === 'running' ? 'bg-amber-500'
                      : 'bg-gray-400'
                  }`} />
                </button>
              ))}
            </div>
          </ScrollArea>

          {selectedStep && (
            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <NodeBadge step={selectedStep} />
                  <span className="text-xs text-muted-foreground">{selectedStep.nodeType.replace(/_/g, ' ')}</span>
                  {selectedStep.finishedAt && (
                    <span className="text-xs text-muted-foreground">
                      finished {new Date(selectedStep.finishedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>

                {tab === 'What Went In' && (
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed">
                    {rawJson ? JSON.stringify(selectedStep.input ?? {}, null, 2) : pretty(extractHumanReadableInput(selectedStep.input))}
                  </pre>
                )}

                {tab === 'Thought Process' && (
                  <div className="space-y-2">
                    {!isAgentStep(selectedStep) ? (
                      <p className="text-sm text-muted-foreground">
                        Only AI Employee steps carry a decision trail. This step is deterministic: check
                        {' '}What Went In and What Came Out, or the error message below.
                      </p>
                    ) : agentLoading ? (
                      <p className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Loading the agent&apos;s decision trail…
                      </p>
                    ) : !agentRecord ? (
                      <p className="text-sm text-muted-foreground">
                        The agent&apos;s recorded trail is not available for this step (it may have been pruned, or you
                        may not have access to this agent run&apos;s history).
                      </p>
                    ) : (
                      <>
                        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                          <Badge variant="outline">{agentRecord.provider || 'provider?'} · {agentRecord.model || 'model?'}</Badge>
                          <Badge variant="outline">{agentRecord.status || 'unknown'}</Badge>
                          {typeof agentRecord.totalTokens === 'number' && <Badge variant="outline">{agentRecord.totalTokens.toLocaleString()} tokens</Badge>}
                          {typeof agentRecord.toolCount === 'number' && <Badge variant="outline">{agentRecord.toolCount} tool calls</Badge>}
                          {agentRecord.trace?.stopReason && <Badge variant="outline">stop: {agentRecord.trace.stopReason}</Badge>}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Prompts and model reasoning are never recorded (office security policy). What is recorded:
                          every tool the agent chose to run, and whether it succeeded.
                        </p>
                        {(agentRecord.toolActions || []).length > 0 ? (
                          <ol className="space-y-1">
                            {(agentRecord.toolActions || []).map((action, index) => (
                              <li key={`${action.name || 'tool'}-${index}`} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs">
                                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${action.status === 'succeeded' ? 'bg-emerald-500' : action.status === 'failed' ? 'bg-red-500' : 'bg-amber-500'}`} />
                                <span className="font-medium">{action.tool || action.name || 'tool'}</span>
                                {action.operation && <span className="text-muted-foreground">· {action.integration}:{action.operation}</span>}
                                <span className="ml-auto text-muted-foreground">
                                  {typeof action.durationMs === 'number' ? `${(action.durationMs / 1000).toFixed(1)}s` : ''}
                                </span>
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <p className="text-xs text-muted-foreground">The agent answered directly without calling any tools.</p>
                        )}
                      </>
                    )}
                    {selectedStep.errorCode && (
                      <div className="rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                        <span className="font-semibold">{selectedStep.errorCode}</span>
                        {selectedStep.errorMessage ? ` — ${selectedStep.errorMessage}` : ''}
                      </div>
                    )}
                  </div>
                )}

                {tab === 'What Came Out' && (
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed">
                    {rawJson ? JSON.stringify(selectedStep.output ?? null, null, 2) : pretty(extractHumanReadableOutput(selectedStep))}
                  </pre>
                )}
              </div>
            </ScrollArea>
          )}
        </div>
      )}
    </div>
  )
}

/** Inputs hold trigger + upstream payloads; the readable part is the trigger. */
function extractHumanReadableInput(input: unknown): unknown {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const readable: Record<string, unknown> = {}
    if (record.trigger !== undefined) readable.trigger = record.trigger
    const upstream = record.upstream
    if (upstream && typeof upstream === 'object' && !Array.isArray(upstream)) {
      for (const [key, value] of Object.entries(upstream as Record<string, unknown>)) {
        readable[key.replace(/_/g, ' ')] = value
      }
    }
    if (Object.keys(readable).length > 0) return readable
  }
  return input
}

/** AI steps carry finalAnswer; everything else shows the output as-is. */
function extractHumanReadableOutput(step: InspectorRunStep): unknown {
  const output = step.output
  if (isAgentStep(step) && output && typeof output === 'object' && !Array.isArray(output)) {
    const record = output as Record<string, unknown>
    if (typeof record.finalAnswer === 'string') {
      return {
        answer: record.finalAnswer,
        model: record.model,
        tokens: record.totalTokens,
        'tool actions': record.actions,
      }
    }
  }
  return output
}
