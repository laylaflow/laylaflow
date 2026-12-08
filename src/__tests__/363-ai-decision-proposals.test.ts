import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { supabaseAdmin } from '@/lib/db'
import {
  AI_DECISION_NODE_TYPES,
  MIN_RATIO,
  MIN_WINDOW,
  SCAN_WINDOW,
  detectForWorkflow,
  extractDecision,
  normalizeDecisionText,
  scanDefinitionDecisions,
  suggestedOutputFor,
  type DecisionObservation,
} from '@/services/ai-decision-detector'
import { sweepDetectRepeatingDecisions } from '@/services/ai-decision-sweep'
import { estimateWorkflowAiNodeBudget } from '@/services/ai-budget'
import { openaiCompletionExecutor, aiAgentExecutor } from '@/services/node-executors/ai'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'

/**
 * Duplicate decision detection — the deterministic replacement pipeline:
 * detection thresholds and fingerprints, the suggested output shape that
 * keeps downstream references working, the zero-token executor and budget
 * behavior for pinned steps, the sweep plumbing through the fencing RPC,
 * and the source contracts for migration, routes and worker registration.
 */

describe('decision normalization and extraction', () => {
  test('normalization collapses whitespace and caps length', () => {
    expect(normalizeDecisionText('  Urgent \n\t reply  ')).toBe('Urgent reply')
    expect(normalizeDecisionText('   ')).toBeNull()
    expect(normalizeDecisionText(42)).toBeNull()
    const long = 'x'.repeat(5000)
    expect(normalizeDecisionText(long)).toHaveLength(4000)
  })

  test('ai_agent decisions come from output.response', () => {
    const decision = extractDecision('ai_agent', { response: 'Send follow-up', model: 'gpt-4o', usage: { total_tokens: 100 } })
    expect(decision?.value).toBe('Send follow-up')
    expect(extractDecision('ai_agent', { response: '' })).toBeNull()
    expect(extractDecision('ai_agent', {})).toBeNull()
  })

  test('openai_completion decisions prefer structured json, else text', () => {
    const structured = extractDecision('openai_completion', { text: 'noise', json: { route: 'billing' } })
    expect(structured?.value).toBe('{"route":"billing"}')
    const plain = extractDecision('openai_completion', { text: 'Approve' })
    expect(plain?.value).toBe('Approve')
    expect(extractDecision('openai_completion', {})).toBeNull()
    expect(extractDecision('condition', { branch: 'true' })).toBeNull()
  })

  test('suggested output mirrors what downstream steps reference and drops model artifacts', () => {
    expect(suggestedOutputFor('ai_agent', { response: 'Urgent', usage: { total_tokens: 99 }, model: 'gpt-4o' })).toEqual({ response: 'Urgent' })
    expect(suggestedOutputFor('openai_completion', { text: 'hello', json: { a: 1 }, selfHealAttempts: 2 })).toEqual({ text: 'hello', json: { a: 1 } })
    expect(suggestedOutputFor('openai_completion', { text: 'plain' })).toEqual({ text: 'plain' })
    expect(suggestedOutputFor('ai_agent', {})).toBeNull()
  })
})

describe('scanDefinitionDecisions — thresholds and fingerprints', () => {
  const node = { id: 'triage', type: 'ai_agent' as const, position: { x: 0, y: 0 }, data: { label: 'Triage' } }
  const definition = { nodes: [node] }

  const observations = (values: string[]): DecisionObservation[] =>
    values.map((value, index) => ({
      nodeId: 'triage',
      nodeType: 'ai_agent' as const,
      value,
      rawOutput: { response: value, usage: { total_tokens: 50 + index } },
    }))

  test('a window below the minimum produces no candidate', () => {
    expect(scanDefinitionDecisions(definition, observations(['urgent', 'urgent', 'urgent', 'urgent']))).toHaveLength(0)
  })

  test('a dominant answer under the ratio produces no candidate', () => {
    const result = scanDefinitionDecisions(definition, observations(['urgent', 'urgent', 'urgent', 'urgent', 'normal', 'low', 'normal', 'low']))
    expect(result).toHaveLength(0)
  })

  test('a repeating decision produces a candidate with the expected fingerprint and window', () => {
    const values = [...Array(5).fill('urgent'), 'normal']
    const candidates = scanDefinitionDecisions(definition, observations(values))
    expect(candidates).toHaveLength(1)
    const candidate = candidates[0]
    expect(candidate.nodeId).toBe('triage')
    expect(candidate.nodeLabel).toBe('Triage')
    expect(candidate.decisionValue).toBe('urgent')
    expect(candidate.occurrences).toBe(5)
    expect(candidate.windowTotal).toBe(6)
    expect(candidate.decisionFingerprint).toBe(createHash('sha256').update('urgent', 'utf8').digest('hex'))
    expect(candidate.suggestedOutput).toEqual({ response: 'urgent' })
  })

  test('constants line up with the documented behavior', () => {
    expect(AI_DECISION_NODE_TYPES).toEqual(['ai_agent', 'openai_completion'])
    expect(MIN_WINDOW).toBe(5)
    expect(MIN_RATIO).toBe(0.8)
    expect(SCAN_WINDOW).toBe(12)
  })
})

describe('zero-token pinned steps', () => {
  test('the budget estimator charges nothing for a pinned step', () => {
    const pinned = estimateWorkflowAiNodeBudget('ai_agent', { deterministicOutput: { response: 'urgent' }, prompt: 'x'.repeat(1000) }, {})
    expect(pinned).toBe(0)
    const unpinned = estimateWorkflowAiNodeBudget('ai_agent', { prompt: 'x'.repeat(3000) }, {})
    expect(unpinned).toBeGreaterThan(0)
  })

  test('openai_completion returns the pinned answer without provider work', async () => {
    const result = await openaiCompletionExecutor.execute({
      node: { id: 'n1', type: 'openai_completion', data: { deterministicOutput: { text: 'Approved', json: { ok: true } } } },
      context: {},
    })
    expect(result.error).toBeUndefined()
    expect(result.durationMs).toBe(0)
    expect(result.output).toEqual({ text: 'Approved', json: { ok: true }, deterministic: true })
  })

  test('ai_agent returns the pinned answer without resolving a provider or key', async () => {
    const result = await aiAgentExecutor.execute({
      node: { id: 'n2', type: 'ai_agent', data: { deterministicOutput: { response: 'urgent' } } },
      context: {},
    })
    expect(result.error).toBeUndefined()
    expect(result.durationMs).toBe(0)
    expect(result.output).toEqual({ response: 'urgent', deterministic: true })
  })
})

describe('detection plumbing through the fencing RPC', () => {
  const tables: Tables = {}
  let rpcArgs: Record<string, unknown> | null = null
  const fake = createFakeDb(tables, {
    rpc: (name, args) => {
      if (name === 'create_ai_decision_proposal') {
        rpcArgs = args as Record<string, unknown>
        return { data: { id: 'adp-1', existing: false }, error: null }
      }
      return undefined
    },
  })
  const original = {
    from: (supabaseAdmin as unknown as { from: unknown }).from,
    rpc: (supabaseAdmin as unknown as { rpc: unknown }).rpc,
  }

  beforeAll(() => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = fake.from
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = fake.rpc
  })

  afterAll(() => {
    ;(supabaseAdmin as unknown as { from: unknown }).from = original.from
    ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = original.rpc
  })

  beforeEach(() => {
    for (const key of Object.keys(tables)) delete tables[key]
    rpcArgs = null
  })

  test('detectForWorkflow files one fenced proposal for a repeating decision', async () => {
    const outputs = [...Array(5).fill('urgent'), 'normal']
    tables.workflows = [{
      id: 'wf-1',
      project_id: 'p1',
      version: 7,
      definition: { nodes: [{ id: 'triage', type: 'ai_agent', data: { label: 'Triage' } }], edges: [] },
      projects: { org_id: 'org-a' },
    }]
    tables.executions = outputs.map((_, index) => ({ id: `e-${index}`, workflow_id: 'wf-1', status: 'completed', created_at: new Date().toISOString() }))
    tables.node_executions = outputs.map((value, index) => ({
      id: `ne-${index}`,
      execution_id: `e-${index}`,
      node_id: 'triage',
      node_type: 'ai_agent',
      status: 'success',
      output: { response: value },
    }))

    const result = await detectForWorkflow('wf-1')
    expect(result.created).toBe(1)
    const args = rpcArgs
    expect(args?.p_org_id).toBe('org-a')
    expect(args?.p_node_id).toBe('triage')
    expect(args?.p_node_type).toBe('ai_agent')
    expect(args?.p_occurrences).toBe(5)
    expect(args?.p_window_total).toBe(6)
    expect(args?.p_base_workflow_version).toBe(7)
    expect(args?.p_decision_fingerprint).toBe(createHash('sha256').update('urgent', 'utf8').digest('hex'))
    expect(args?.p_suggested_output).toEqual({ response: 'urgent' })
  })

  test('a workflow with too few completed runs is skipped', async () => {
    tables.workflows = [{
      id: 'wf-2',
      project_id: 'p1',
      version: 1,
      definition: { nodes: [{ id: 'triage', type: 'ai_agent', data: { label: 'Triage' } }], edges: [] },
      projects: { org_id: 'org-a' },
    }]
    tables.executions = [1, 2, 3].map(index => ({ id: `e-${index}`, workflow_id: 'wf-2', status: 'completed', created_at: new Date().toISOString() }))
    tables.node_executions = [1, 2, 3].map(index => ({
      id: `ne-${index}`,
      execution_id: `e-${index}`,
      node_id: 'triage',
      node_type: 'ai_agent',
      status: 'success',
      output: { response: 'same' },
    }))
    const result = await detectForWorkflow('wf-2')
    expect(result.created).toBe(0)
    expect(result.skipped).toBe(1)
    expect(rpcArgs).toBeNull()
  })

  test('the sweep walks workflows with recent completed runs through the detector', async () => {
    tables.executions = [1, 2].map(index => ({ id: `x-${index}`, workflow_id: `wf-${index}`, status: 'completed', created_at: new Date().toISOString() }))
    const seen: string[] = []
    const summary = await sweepDetectRepeatingDecisions({
      detect: async workflowId => {
        seen.push(workflowId)
        return { workflowId, scans: 1, created: workflowId === 'wf-1' ? 1 : 0, skipped: 0 }
      },
      now: () => 1_000_000,
    })
    expect(seen.sort()).toEqual(['wf-1', 'wf-2'])
    expect(summary.workflowsScanned).toBe(2)
    expect(summary.proposalsCreated).toBe(1)
  })
})

describe('decision proposal contracts', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

  test('the migration creates the table with one pending offer per step and fenced RPCs', () => {
    const migration = read('supabase/migrations/0220_ai_decision_proposals.sql')
    expect(migration).toContain('create table if not exists public.ai_decision_proposals')
    expect(migration).toContain('unique index if not exists ai_decision_proposals_one_pending_per_node')
    expect(migration).toContain('where status = ')
    expect(migration).toContain("check (node_type in ('ai_agent','openai_completion'))")
    expect(migration).toContain('create or replace function public.create_ai_decision_proposal')
    expect(migration).toContain('create or replace function public.apply_ai_decision_proposal')
    expect(migration).toContain("coalesce(auth.role(), '') <> 'service_role'")
    expect(migration).toContain("actor_role not in ('owner','admin')")
    expect(migration).toContain('base_workflow_sha256')
    expect(migration).toContain("'workflow_changed'")
    expect(migration).toContain('jsonb_set(')
    expect(migration).toContain("array['nodes', (node_position - 1)::text, 'data', 'deterministicOutput']")
    expect(migration).toContain('revoke all on public.ai_decision_proposals from anon, authenticated')
  })

  test('the executors, estimator and worker all honor pinned decisions', () => {
    expect(read('src/services/node-executors/ai.ts')).toContain('node.data.deterministicOutput')
    expect(read('src/services/ai-budget.ts')).toContain('nodeData?.deterministicOutput')
    expect(read('src/services/execution-engine.ts')).toContain('stepNode.data?.deterministicOutput')
    expect(read('src/worker.ts')).toContain('startAiDecisionSweep')
    expect(read('src/worker.ts')).toContain('stopAiDecisionSweep')
  })

  test('the API routes gate the inbox correctly', () => {
    const list = read('src/app/api/v1/ai/decisions/route.ts')
    expect(list).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    const apply = read('src/app/api/v1/ai/decisions/[id]/apply/route.ts')
    expect(apply).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(apply).toContain('apply_ai_decision_proposal')
    expect(apply).toContain('ai_decision_proposal.applied')
    const dismiss = read('src/app/api/v1/ai/decisions/[id]/route.ts')
    expect(dismiss).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    expect(dismiss).toContain(".eq('status', 'pending')")
  })
})


describe('AI decision proposal RPC privilege lockdown', () => {
  test('privileged SECURITY DEFINER RPCs are executable only by service_role', () => {
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0225_ai_decision_proposal_rpc_lockdown.sql'), 'utf8')
    expect(migration).toContain('revoke all on function public.create_ai_decision_proposal(')
    expect(migration).toContain('revoke all on function public.apply_ai_decision_proposal(')
    expect(migration).toContain(') from public, anon, authenticated;')
    expect(migration.match(/grant execute on function public\.(?:create|apply)_ai_decision_proposal/g)).toHaveLength(2)
    expect(migration).toContain(') to service_role;')
  })
})
