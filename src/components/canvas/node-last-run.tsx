'use client'

/**
 * "Last run" block at the top of a step's panel: what this one step did in the workflow's most recent run, from the
 * records the run actually wrote. Tokens appear only when the provider reported them; cost is never guessed.
 */

import { memo, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { latestStepRecord, summarizeStepRun } from '@/lib/node-last-run'
import { formatRunDuration } from './last-run-story'
import { AGENT_TRAINING_INPUT_MAX_CHARS, AGENT_TRAINING_MAX_EXAMPLES, AGENT_TRAINING_OUTPUT_MAX_CHARS, readAgentTrainingExamples } from '@/lib/agent-training'
import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_MAX_PER_AGENT, AGENT_SKILL_NAME_MAX_CHARS, readAgentSkillIds } from '@/lib/agent-skill-utils'
import { api } from '@/lib/api-client'

const TONE: Record<string, string> = {
  ok: 'bg-emerald-500',
  waiting: 'bg-violet-500',
  failed: 'bg-rose-500',
  skipped: 'bg-slate-300',
  running: 'bg-amber-500 animate-pulse',
}

export const NodeLastRun = memo(function NodeLastRun({ nodeId }: { nodeId: string }) {
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const fetchExecutions = useAppStore(s => s.fetchExecutions)
  const selectExecution = useAppStore(s => s.selectExecution)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  const latest = workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const loaded = latest ? nodeExecutions[latest.id] : undefined

  useEffect(() => {
    if (latest && !loaded) void fetchNodeExecutions(latest.id)
  }, [latest, loaded, fetchNodeExecutions])

  const record = latest ? latestStepRecord(loaded, nodeId) : undefined
  if (!record || !latest) return null
  // The server replays finished runs (failed, timed-out or successful) from a chosen step.
  const canRunFromHere = latest.status === 'failed' || latest.status === 'timeout' || latest.status === 'completed'

  const runFromHere = async () => {
    setStarting(true)
    try {
      const response = await api.post<{ executionId: string }>(
        `/api/v1/executions/${encodeURIComponent(latest.id)}/replay-step`,
        { fromNodeId: nodeId, confirmSideEffects: true },
      )
      if (!response.success) throw new Error(response.error || 'Could not start the run')
      const newId = response.data?.executionId
      if (!newId) throw new Error('The run did not start')
      await fetchExecutions(latest.workflowId)
      selectExecution(newId)
      await fetchNodeExecutions(newId)
      toast.success('Started a new run from this step')
      setConfirming(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not start the run')
    } finally {
      setStarting(false)
    }
  }
  const run = summarizeStepRun(record)
  const duration = formatRunDuration(run.durationMs)

  return (
    <div data-testid="node-last-run" className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <div className="flex items-center gap-2 text-[11px] text-slate-500">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', TONE[run.tone])} />
        <span className="font-semibold text-slate-700">Last run: {run.headline}</span>
        <span className="ml-auto flex items-center gap-2 whitespace-nowrap">
          {duration && <span>{duration}</span>}
          {run.tokens !== null && <span>{run.tokens.toLocaleString('en-US')} tokens</span>}
          {run.retries > 0 && <span>{run.retries} {run.retries === 1 ? 'retry' : 'retries'}</span>}
        </span>
      </div>
      {run.detail && <p className="mt-1 text-[11px] leading-snug text-rose-700">{run.detail}</p>}
      {canRunFromHere && !confirming && (
        <button type="button" data-testid="node-run-from-here" onClick={() => setConfirming(true)} className="mt-2 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50">
          Run again from this step
        </button>
      )}
      {canRunFromHere && confirming && (
        <div data-testid="node-run-from-here-confirm" className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
          <p>Steps before this one keep their saved results and do not run again. This step and everything after it run again using the workflow as saved now, which can repeat actions such as sending messages.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={starting} onClick={() => void runFromHere()} className="rounded-md bg-teal-600 px-2 py-1 font-medium text-white hover:bg-teal-700 disabled:opacity-60">{starting ? 'Starting…' : 'Run again'}</button>
            <button type="button" disabled={starting} onClick={() => setConfirming(false)} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-slate-600 hover:bg-slate-50">Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
})


/**
 * Shows the AI Agent's recorded response beside its configured acceptance criteria.
 * The execution status is authoritative for step completion; the response itself is
 * explicitly labelled as an agent report, never as independent proof of the criteria.
 */
export function AgentCompletionReview({ nodeId, successCriteria }: { nodeId: string; successCriteria: unknown }) {
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const selectedExecutionId = useAppStore(s => s.selectedExecutionId)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const [trainingDraft, setTrainingDraft] = useState<{ input: string; expectedOutput: string } | null>(null)
  const [trainingSaved, setTrainingSaved] = useState(false)
  const [skillDraft, setSkillDraft] = useState<{ name: string; description: string; instructions: string } | null>(null)
  const [skillSaving, setSkillSaving] = useState(false)
  const [skillMessage, setSkillMessage] = useState('')
  const [skillError, setSkillError] = useState('')
  const latest = workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const execution = selectedExecutionId
    ? executions.find(item => item.id === selectedExecutionId && item.workflowId === workflowId) ?? latest
    : latest
  const records = execution ? nodeExecutions[execution.id] : undefined

  useEffect(() => {
    if (execution && !records) void fetchNodeExecutions(execution.id)
  }, [execution, records, fetchNodeExecutions])

  const record = latestStepRecord(records, nodeId)
  const criteria = typeof successCriteria === 'string' ? successCriteria.trim().slice(0, 1500) : ''
  useEffect(() => {
    setTrainingDraft(null)
    setTrainingSaved(false)
    setSkillDraft(null)
    setSkillMessage('')
    setSkillError('')
  }, [record?.id])
  if (!record) return null

  const responseValue = record.output?.response ?? record.output?.answer
  const response = typeof responseValue === 'string' ? responseValue.trim().slice(0, 6000) : ''
  const agentNode = workflowDefinition.nodes.find(node => node.id === nodeId && node.type === 'ai_agent')
  const trainingExamples = readAgentTrainingExamples(agentNode?.data.agentTrainingExamples)
  const recordedInput = record.input && typeof record.input === 'object' && !Array.isArray(record.input)
    ? record.input as Record<string, unknown> : {}
  const trainingInputValue = recordedInput.userMessage ?? recordedInput.prompt
  const canSaveTrainingExample = record.status === 'success'
    && typeof trainingInputValue === 'string' && trainingInputValue.trim().length > 0
    && response.length > 0 && trainingExamples.length < AGENT_TRAINING_MAX_EXAMPLES
  const saveTrainingExample = () => {
    if (!trainingDraft || !agentNode || trainingExamples.length >= AGENT_TRAINING_MAX_EXAMPLES) return
    const next = readAgentTrainingExamples([...trainingExamples, trainingDraft])
    if (next.length !== trainingExamples.length + 1) return
    updateNodeData(nodeId, { agentTrainingExamples: next })
    setTrainingDraft(null)
    setTrainingSaved(true)
  }
  const attachedSkillIds = readAgentSkillIds(agentNode?.data.agentSkillIds)
  const saveReusableSkill = async () => {
    if (!skillDraft || !agentNode || !skillDraft.name.trim() || !skillDraft.instructions.trim()) return
    setSkillSaving(true)
    setSkillError('')
    setSkillMessage('')
    try {
      const response = await api.post<{ id: string; name: string }>('/api/v1/ai/skills', {
        name: skillDraft.name.trim(),
        description: skillDraft.description.trim(),
        instructions: skillDraft.instructions.trim(),
      })
      if (!response.success || !response.data?.id) throw new Error(response.success ? 'The server did not return the new skill' : response.error)
      if (attachedSkillIds.length < AGENT_SKILL_MAX_PER_AGENT) {
        updateNodeData(nodeId, { agentSkillIds: [...attachedSkillIds, response.data.id] })
        setSkillMessage('Reusable skill created and attached to this agent. It will be used on future runs after the workflow is saved.')
      } else {
        setSkillMessage('Reusable skill created in the organization library. This agent already has five skills attached; remove one before attaching this skill.')
      }
      setSkillDraft(null)
    } catch (cause) {
      setSkillError(cause instanceof Error ? cause.message : 'Could not create reusable skill')
    } finally {
      setSkillSaving(false)
    }
  }
  const toolActions = Array.isArray(record.output?.toolsUsed)
    ? record.output.toolsUsed.slice(0, 12).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const action = item as Record<string, unknown>
        const tool = typeof action.tool === 'string' ? action.tool.trim().slice(0, 100) : ''
        if (!tool) return []
        return [{ tool, ok: action.ok === true }]
      })
    : []
  const proposalsCreated = typeof record.output?.proposalsCreated === 'number'
    && Number.isSafeInteger(record.output.proposalsCreated) && record.output.proposalsCreated >= 0
    ? record.output.proposalsCreated : 0
  const statusLabel = record.status === 'success' ? 'Step completed'
    : record.status === 'error' || record.status === 'timeout' ? 'Step did not complete'
    : record.status === 'running' ? 'Step is running'
    : record.status === 'waiting' ? 'Waiting for approval or input'
    : record.status === 'skipped' ? 'Step skipped'
    : 'Step pending'

  return (
    <section data-testid="agent-completion-review" className="space-y-2 rounded-lg border border-violet-200 bg-violet-50/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold text-violet-950">Completion review</p>
        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600">{statusLabel}</span>
      </div>
      {criteria ? (
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Configured success criteria</p>
          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-slate-700">{criteria}</p>
        </div>
      ) : (
        <p className="text-[10px] text-slate-500">No success criteria are configured for this agent yet.</p>
      )}
      <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Recorded agent report</p>
        {response ? (
          <div className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-violet-100 bg-white p-2 text-[11px] leading-relaxed text-slate-700">{response}</div>
        ) : (
          <p className="rounded-md bg-white p-2 text-[11px] text-slate-500">This run did not record a text response for the agent.</p>
        )}
        {typeof responseValue === 'string' && responseValue.length > 6000 && (
          <p className="mt-1 text-[10px] text-slate-400">Report shortened for display.</p>
        )}
        {canSaveTrainingExample && !trainingSaved && (
          <div className="mt-2 rounded-md border border-sky-200 bg-sky-50 p-2" data-testid="agent-save-training-example">
            {!trainingDraft ? (
              <button
                type="button"
                onClick={() => setTrainingDraft({
                  input: String(trainingInputValue).trim().slice(0, AGENT_TRAINING_INPUT_MAX_CHARS),
                  expectedOutput: response.slice(0, AGENT_TRAINING_OUTPUT_MAX_CHARS),
                })}
                className="rounded-md border border-sky-200 bg-white px-2 py-1 text-[10px] font-medium text-sky-800 hover:bg-sky-100"
                data-testid="agent-prepare-training-example"
              >
                Use this run as a training example
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-[10px] font-semibold text-sky-950">Review before saving to this agent</p>
                <label className="block text-[10px] text-slate-600">
                  Example input
                  <textarea
                    value={trainingDraft.input}
                    maxLength={AGENT_TRAINING_INPUT_MAX_CHARS}
                    onChange={event => setTrainingDraft(current => current ? { ...current, input: event.target.value } : current)}
                    className="mt-1 min-h-16 w-full rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-700"
                    data-testid="agent-training-example-input"
                  />
                </label>
                <label className="block text-[10px] text-slate-600">
                  Expected output
                  <textarea
                    value={trainingDraft.expectedOutput}
                    maxLength={AGENT_TRAINING_OUTPUT_MAX_CHARS}
                    onChange={event => setTrainingDraft(current => current ? { ...current, expectedOutput: event.target.value } : current)}
                    className="mt-1 min-h-20 w-full rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-700"
                    data-testid="agent-training-example-output"
                  />
                </label>
                <p className="text-[10px] text-slate-500">Nothing is learned automatically. Edit and save only if this response is a good example. The example is stored on this workflow's agent node, not shared with other agents.</p>
                <div className="flex gap-2">
                  <button type="button" disabled={!trainingDraft.input.trim() || !trainingDraft.expectedOutput.trim()} onClick={saveTrainingExample} className="rounded-md bg-sky-700 px-2 py-1 text-[10px] font-medium text-white disabled:opacity-50" data-testid="agent-confirm-training-example">Save example</button>
                  <button type="button" onClick={() => setTrainingDraft(null)} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600">Cancel</button>
                </div>
              </div>
            )}
          </div>
        )}
        {trainingSaved && <p className="mt-2 text-[10px] text-emerald-700" data-testid="agent-training-example-saved">Saved to this agent's training examples. It will be used on future runs after the workflow is saved.</p>}
        {record.status === 'success' && response && agentNode && (
          <div className="mt-2 rounded-md border border-indigo-200 bg-indigo-50 p-2" data-testid="agent-create-reusable-skill">
            {!skillDraft ? (
              <button
                type="button"
                onClick={() => {
                  setSkillError('')
                  setSkillMessage('')
                  setSkillDraft({
                    name: 'New procedure from agent run'.slice(0, AGENT_SKILL_NAME_MAX_CHARS),
                    description: 'User-authored reusable procedure based on a reviewed successful agent run.',
                    instructions: '',
                  })
                }}
                className="rounded-md border border-indigo-200 bg-white px-2 py-1 text-[10px] font-medium text-indigo-800 hover:bg-indigo-100"
                data-testid="agent-prepare-reusable-skill"
              >
                Turn this run into a reusable skill
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-[10px] font-semibold text-indigo-950">Author and review the procedure</p>
                <p className="text-[10px] text-slate-600">The run is a reference, not an executable procedure. Write the steps you want the agent to follow. Skill instructions cannot grant tools or bypass approvals.</p>
                <label className="block text-[10px] text-slate-600">
                  Skill name
                  <input value={skillDraft.name} maxLength={AGENT_SKILL_NAME_MAX_CHARS} onChange={event => setSkillDraft(current => current ? { ...current, name: event.target.value } : current)} className="mt-1 h-8 w-full rounded border border-slate-200 bg-white px-2 text-[11px] text-slate-700" data-testid="agent-skill-draft-name" />
                </label>
                <label className="block text-[10px] text-slate-600">
                  Description
                  <input value={skillDraft.description} maxLength={AGENT_SKILL_DESCRIPTION_MAX_CHARS} onChange={event => setSkillDraft(current => current ? { ...current, description: event.target.value } : current)} className="mt-1 h-8 w-full rounded border border-slate-200 bg-white px-2 text-[11px] text-slate-700" data-testid="agent-skill-draft-description" />
                </label>
                <label className="block text-[10px] text-slate-600">
                  Procedure instructions
                  <textarea value={skillDraft.instructions} maxLength={AGENT_SKILL_INSTRUCTIONS_MAX_CHARS} onChange={event => setSkillDraft(current => current ? { ...current, instructions: event.target.value } : current)} rows={6} placeholder="Write the steps, decision rules, required checks and expected outputs…" className="mt-1 min-h-28 w-full rounded border border-slate-200 bg-white p-2 text-[11px] text-slate-700" data-testid="agent-skill-draft-instructions" />
                </label>
                <p className="text-[10px] text-slate-500">This creates an organization-wide reusable skill. Creation is explicit; the skill is attached to this agent only if it has fewer than five attached skills.</p>
                {skillError && <p role="alert" className="text-[10px] text-rose-700">{skillError}</p>}
                <div className="flex gap-2">
                  <button type="button" disabled={skillSaving || !skillDraft.name.trim() || !skillDraft.instructions.trim()} onClick={() => void saveReusableSkill()} className="rounded-md bg-indigo-700 px-2 py-1 text-[10px] font-medium text-white disabled:opacity-50" data-testid="agent-confirm-reusable-skill">{skillSaving ? 'Creating…' : 'Create reusable skill'}</button>
                  <button type="button" disabled={skillSaving} onClick={() => setSkillDraft(null)} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600">Cancel</button>
                </div>
              </div>
            )}
            {skillMessage && <p role="status" className="mt-2 text-[10px] text-emerald-700" data-testid="agent-reusable-skill-created">{skillMessage}</p>}
          </div>
        )}
        {record.status === 'success' && trainingExamples.length >= AGENT_TRAINING_MAX_EXAMPLES && (
          <p className="mt-2 text-[10px] text-slate-500">This agent already has {AGENT_TRAINING_MAX_EXAMPLES} training examples. Remove one in its Training Examples settings before adding another.</p>
        )}
        {toolActions.length > 0 && (
          <div className="mt-2 space-y-1" data-testid="agent-tool-action-summary">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Recorded tool actions</p>
            {toolActions.map((action, index) => (
              <div key={index} className="flex items-center gap-2 rounded bg-white px-2 py-1 text-[10px]">
                <span className={action.ok ? 'text-emerald-700' : 'text-rose-700'} aria-label={action.ok ? 'Tool succeeded' : 'Tool failed'}>{action.ok ? '✓' : '!'}</span>
                <span className="min-w-0 flex-1 break-all text-slate-700">{action.tool}</span>
                <span className="shrink-0 text-slate-400">{action.ok ? 'Succeeded' : 'Failed'}</span>
              </div>
            ))}
            {Array.isArray(record.output?.toolsUsed) && record.output.toolsUsed.length > toolActions.length && (
              <p className="text-[10px] text-slate-400">{record.output.toolsUsed.length - toolActions.length} additional actions not shown.</p>
            )}
          </div>
        )}
        {proposalsCreated > 0 && <p className="mt-1 text-[10px] text-violet-700">{proposalsCreated} action proposal{proposalsCreated === 1 ? '' : 's'} created; proposals still require their configured approval before execution.</p>}
      </div>
      <p className="text-[10px] leading-relaxed text-violet-800">
        This report is generated by the agent. The step status confirms whether the executor completed, but does not independently prove that every success criterion was satisfied.
      </p>
    </section>
  )
}
