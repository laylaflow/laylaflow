'use client'

import { useMemo, useState } from 'react'
import { Pin, PinOff, Play, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { collectTestOutputs, getPinned, pinOutput, testBlockReason, unpinPatch } from '@/lib/node-test'
import { latestNodeExecution, previewJson } from '@/lib/run-flow'
import type { WorkflowNode } from '@/lib/types'

type TestResult = {
  status: 'success' | 'error'
  output: Record<string, unknown>
  error: { message: string; code?: string; retryable?: boolean } | null
  retryGuidance?: string | null
  durationMs: number
  correlationId?: string
  live?: boolean
  integration?: string
  operation?: string
}

/** Test one step with sample data, and pin its output so later steps can be built without re-triggering. */
export function NodeTestPanel({ node }: { node: WorkflowNode }) {
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const definition = useAppStore(s => s.workflowDefinition)
  const selectedExecutionId = useAppStore(s => s.selectedExecutionId)
  const entries = useAppStore(s => (selectedExecutionId ? s.nodeExecutions[selectedExecutionId] : undefined))
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const [sample, setSample] = useState('{\n  \n}')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<TestResult | null>(null)

  const blocked = testBlockReason(node)
  const pinned = getPinned(node)
  const lastRunOutput = useMemo(() => {
    const own = latestNodeExecution(entries, node.id)
    return own?.status === 'success' && own.output && typeof own.output === 'object' ? (own.output as Record<string, unknown>) : null
  }, [entries, node.id])

  const pin = (output: Record<string, unknown>) => {
    const next = pinOutput(node.data, output)
    if (!next.ok) { toast.error(next.reason); return }
    updateNodeData(node.id, next.data)
    toast.success('Output pinned', { description: 'Later steps can be tested against it. Real runs still execute this step.' })
  }

  const runTest = async () => {
    if (!workflowId) return
    let triggerData: unknown
    try { triggerData = JSON.parse(sample) } catch { toast.error('Sample trigger data must be valid JSON'); return }
    if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) { toast.error('Sample trigger data must be a JSON object'); return }
    const lastRun: Record<string, Record<string, unknown> | undefined> = {}
    for (const entry of entries ?? []) {
      if (entry.status === 'success' && entry.output && typeof entry.output === 'object') lastRun[entry.nodeId] = entry.output as Record<string, unknown>
    }
    setRunning(true)
    setResult(null)
    try {
      const response = await api.post<TestResult>(`/api/v1/workflows/${encodeURIComponent(workflowId)}/test-node`, {
        node: { id: node.id, type: node.type, data: node.data },
        outputs: collectTestOutputs(definition, node.id, lastRun),
        triggerData,
      })
      if (!response.success || !response.data) throw new Error(!response.success ? response.error : 'No result')
      setResult(response.data)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not test this step') }
    finally { setRunning(false) }
  }

  const shown = result ? previewJson(result.error ? { error: result.error.message } : result.output, 1500) : null
  const pinnedPreview = pinned ? previewJson(pinned, 1500) : null

  return (
    <section data-testid="node-test" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-slate-700">Test this step</span>
        {pinned && <span data-testid="node-pinned-badge" className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-medium text-amber-800"><Pin className="h-2.5 w-2.5" />Pinned</span>}
      </div>

      {blocked ? (
        <p data-testid="node-test-blocked" className="text-[10px] leading-snug text-slate-500">{blocked}</p>
      ) : (
        <>
          <label className="block text-[10px] text-slate-500" htmlFor="node-test-sample">Sample trigger data (used as {'{{ trigger.field }}'})</label>
          <Textarea id="node-test-sample" value={sample} onChange={e => setSample(e.target.value)} rows={3} className="font-mono text-[10px]" />
          <Button size="sm" className="h-7 w-full text-xs" disabled={running} onClick={runTest} data-testid="node-test-run">
            {running ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : <Play className="mr-1.5 h-3 w-3" />}Test step
          </Button>
          <p className="text-[10px] leading-snug text-slate-400">Other steps stand in with their pinned output, or their output from the run you are viewing. Nothing is saved or sent. App steps that only read run live with their connection.</p>
        </>
      )}

      {shown && result && (
        <div data-testid="node-test-result" className="space-y-1.5">
          <div className={`text-[10px] font-medium ${result.error ? 'text-rose-600' : 'text-emerald-700'}`}>{result.error ? 'Failed' : 'Succeeded'} in {result.durationMs} ms</div>
          {result.live && <p data-testid="node-test-live" className="text-[10px] text-slate-500">Live result from {result.integration}: {result.operation}. Nothing was changed in the app.</p>}
          <pre className="max-h-40 overflow-auto rounded bg-white p-2 text-[10px] leading-snug ring-1 ring-slate-200">{shown.text}{shown.truncated ? '\n…' : ''}</pre>
          {result.error && result.retryGuidance && <p role="status" data-testid="node-test-guidance" className="rounded bg-rose-50 p-1.5 text-[10px] text-rose-700">{result.retryGuidance}</p>}
          {result.correlationId && <p className="text-[9px] text-slate-400">Reference for support: <span className="select-all font-mono" data-testid="node-test-correlation">{result.correlationId}</span></p>}
          {!result.error && <Button size="sm" variant="outline" className="h-7 w-full text-xs" onClick={() => pin(result.output)} data-testid="node-test-pin"><Pin className="mr-1.5 h-3 w-3" />Pin this output</Button>}
        </div>
      )}

      {!result && lastRunOutput && (
        <Button size="sm" variant="outline" className="h-7 w-full text-xs" onClick={() => pin(lastRunOutput)} data-testid="node-pin-last-run"><Pin className="mr-1.5 h-3 w-3" />Pin output from the viewed run</Button>
      )}

      {pinnedPreview && (
        <div className="space-y-1.5">
          <pre data-testid="node-pinned-preview" className="max-h-32 overflow-auto rounded bg-amber-50 p-2 text-[10px] leading-snug ring-1 ring-amber-200">{pinnedPreview.text}{pinnedPreview.truncated ? '\n…' : ''}</pre>
          <Button size="sm" variant="ghost" className="h-7 w-full text-xs" onClick={() => updateNodeData(node.id, unpinPatch())} data-testid="node-unpin"><PinOff className="mr-1.5 h-3 w-3" />Unpin</Button>
        </div>
      )}
    </section>
  )
}
