'use client'

import { useCallback, useEffect, useState } from 'react'
import { Play, RefreshCw, FlaskConical } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Textarea } from '@/components/ui/textarea'

type TestRun = { id: string; execution_id: string; status: string; created_at: string; assertion_results: Array<{ nodeId: string; path: string; operator: string; passed: boolean; actual: unknown; message: string }> }
const initialInput = '{\n  "example": true\n}'
const initialAssertions = '[\n  { "nodeId": "REPLACE_WITH_NODE_ID", "path": "result", "operator": "exists" }\n]'

export function WorkflowTestRunner() {
  const workflowId = useAppStore(state => state.selectedWorkflowId)
  const [input, setInput] = useState(initialInput)
  const [assertions, setAssertions] = useState(initialAssertions)
  const [runs, setRuns] = useState<TestRun[]>([])
  const [running, setRunning] = useState(false)
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    if (!workflowId) return
    setLoading(true)
    try {
      const response = await api.get<TestRun[]>(`/api/v1/workflows/${encodeURIComponent(workflowId)}/tests`)
      if (response.success && response.data) setRuns(response.data)
    } catch { toast.error('Could not load workflow test history') }
    finally { setLoading(false) }
  }, [workflowId])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (!workflowId || !runs.some(run => run.status === 'pending')) return
    const timer = window.setInterval(() => { void refresh() }, 2500)
    return () => window.clearInterval(timer)
  }, [workflowId, runs, refresh])

  const runTest = async () => {
    if (!workflowId) return
    let parsedInput: unknown
    let parsedAssertions: unknown
    try { parsedInput = JSON.parse(input) } catch { toast.error('Input payload must be valid JSON'); return }
    try { parsedAssertions = JSON.parse(assertions) } catch { toast.error('Assertions must be valid JSON'); return }
    if (!parsedInput || typeof parsedInput !== 'object' || Array.isArray(parsedInput)) { toast.error('Input payload must be a JSON object'); return }
    setRunning(true)
    try {
      const response = await api.post<{ id: string; execution_id: string; status: string }>(`/api/v1/workflows/${encodeURIComponent(workflowId)}/tests`, { input: parsedInput, assertions: parsedAssertions })
      if (!response.success || !response.data) throw new Error(!response.success ? response.error : 'Test run was not created')
      toast.success('Workflow test execution started', { description: `Execution ${response.data.execution_id.slice(0, 18)}` })
      await refresh()
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not start workflow test') }
    finally { setRunning(false) }
  }

  return <div className="flex h-full min-h-0 flex-col bg-white">
    <div className="flex items-center justify-between border-b px-4 py-2">
      <div className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-violet-600"/><span className="text-xs font-semibold">Workflow test runner</span><span className="text-[10px] text-slate-400">Real executions · saved history</span></div>
      <Button size="sm" variant="ghost" className="h-7" onClick={() => void refresh()} disabled={loading}><RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`}/>Refresh</Button>
    </div>
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 p-3">
      <div className="flex min-h-0 flex-col gap-1.5"><label className="text-[11px] font-medium text-slate-600">Trigger input payload (JSON)</label><Textarea value={input} onChange={event => setInput(event.target.value)} className="min-h-24 flex-1 resize-none font-mono text-[11px]" spellCheck={false}/><label className="text-[11px] font-medium text-slate-600">Expected output assertions (JSON)</label><Textarea value={assertions} onChange={event => setAssertions(event.target.value)} className="min-h-24 flex-1 resize-none font-mono text-[11px]" spellCheck={false}/><p className="text-[10px] text-slate-400">Assertion fields: nodeId, path, operator, expected. Operators: exists, equals, not_equals, contains, greater_than, less_than.</p><Button size="sm" onClick={() => void runTest()} disabled={running || !workflowId} className="self-start"><Play className="mr-1 h-3 w-3"/>{running ? 'Starting…' : 'Run workflow test'}</Button></div>
      <div className="flex min-h-0 flex-col"><div className="mb-1.5 flex items-center justify-between"><label className="text-[11px] font-medium text-slate-600">Test history</label><span className="text-[10px] text-slate-400">Latest 50</span></div><ScrollArea className="min-h-0 flex-1 rounded-md border"><div className="divide-y">{runs.length === 0 ? <p className="p-4 text-xs text-slate-400">No test runs yet. Start a test to create a real execution and save its assertions.</p> : runs.map(run => <div key={run.id} className="space-y-1.5 p-2.5"><div className="flex items-center justify-between gap-2"><span className="font-mono text-[10px] text-slate-500">{run.execution_id.slice(0, 24)}</span><span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${run.status === 'passed' ? 'bg-emerald-50 text-emerald-700' : run.status === 'failed' || run.status === 'execution_failed' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{run.status.replace('_', ' ')}</span></div><p className="text-[10px] text-slate-400">{new Date(run.created_at).toLocaleString()}</p>{run.assertion_results?.map((result, index) => <div key={`${result.nodeId}:${result.path}:${index}`} className="flex items-start gap-1.5 text-[10px]"><span className={result.passed ? 'text-emerald-600' : 'text-rose-600'}>{result.passed ? '✓' : '✕'}</span><span className="min-w-0 break-all text-slate-600">{result.nodeId}.{result.path} — {result.message}</span></div>)}</div>)}</div></ScrollArea></div>
    </div>
  </div>
}
