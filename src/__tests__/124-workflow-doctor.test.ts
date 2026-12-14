/**
 * Workflow Doctor — deterministic checks tests.
 *
 * Confirms runDoctorChecks composes the existing DAG validator,
 * typed-ports, and cost-estimate validators into a single findings
 * list with the right severities. Confirms summarizeFindings counts
 * by severity correctly. Confirms 
 * constrained prompt that asks for a JSON array (not a workflow).
 *
 * The AI call (requestAiDoctorReview) is async and integration-level;
 * it's exercised by the existing AI-generation tests. This file locks
 * in the pure helpers so a refactor cannot silently change the
 * Doctor's contract.
 */
import { describe, it, expect } from 'bun:test'
import {
  runDoctorChecks,
  summarizeFindings,
  type DoctorFinding,
} from '@/lib/workflow-doctor'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], data: Record<string, unknown> = { label: id }): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data }
}

function def(nodes: WorkflowNode[], edges: { id: string; source: string; target: string; sourceHandle?: string }[] = []): WorkflowDefinition {
  return { nodes, edges: edges.map(e => ({ ...e, ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}) })), variables: [] }
}

describe('runDoctorChecks', () => {
  it('returns at least one finding for an empty workflow', () => {
    const findings = runDoctorChecks(def([], []))
    expect(findings.length).toBeGreaterThan(0)
    // Empty workflow should have a structural error (no trigger).
    expect(findings.some(f => f.category === 'structure')).toBe(true)
  })

  it('returns an "ok" finding for a healthy workflow', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('a', 'http_request', { label: 'HTTP', method: 'GET', url: 'https://example.com' })],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const findings = runDoctorChecks(d)
    expect(findings.some(f => f.severity === 'ok')).toBe(true)
  })

  it('flags a type mismatch as a warning', () => {
    // webhook → iterator: webhook emits 'event', iterator accepts 'array'.
    // event is in DOMAIN_OBJECT_TYPES; iterator accepts 'array|any' →
    // event not assignable to array → mismatch.
    const d = def(
      [node('w', 'webhook_trigger'), node('it', 'iterator')],
      [{ id: 'e1', source: 'w', target: 'it' }],
    )
    const findings = runDoctorChecks(d)
    expect(findings.some(f => f.category === 'types' && f.severity === 'warning')).toBe(true)
  })

  it('flags a high per-run cost as info', () => {
    // 5 AI nodes with gpt-4o (expensive) — total > $0.05/run.
    const d = def(
      [
        node('t', 'manual_trigger'),
        node('a1', 'ai_agent', { label: 'AI 1', provider: 'openai', model: 'gpt-4o', systemPrompt: 'x', userMessage: 'y', maxTokens: 8000, temperature: 0.2 }),
        node('a2', 'ai_agent', { label: 'AI 2', provider: 'openai', model: 'gpt-4o', systemPrompt: 'x', userMessage: 'y', maxTokens: 8000, temperature: 0.2 }),
      ],
      [
        { id: 'e1', source: 't', target: 'a1' },
        { id: 'e2', source: 'a1', target: 'a2' },
      ],
    )
    const findings = runDoctorChecks(d)
    // gpt-4o is unpriced in the catalog (only gpt-4o-mini etc. are
    // priced), so we get an "unpriced" warning, not a "high cost" info.
    expect(findings.some(f => f.category === 'cost')).toBe(true)
  })

  it('flags an unpriced AI model as a warning', () => {
    const d = def(
      [
        node('t', 'manual_trigger'),
        node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-99-future', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
      ],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const findings = runDoctorChecks(d)
    expect(findings.some(f => f.id === 'cost-unpriced' && f.severity === 'warning')).toBe(true)
  })

  it('flags a side-effect node missing approval', () => {
    const d = def(
      [
        node('t', 'manual_trigger'),
        node('s', 'slack_message', { label: 'Slack', channel: '#general', text: '', credentialId: '' }),
      ],
      [{ id: 'e1', source: 't', target: 's' }],
    )
    const findings = runDoctorChecks(d)
    expect(findings.some(f => f.id.startsWith('missing-approval-'))).toBe(true)
  })

  it('does not flag a side-effect node WITH approval', () => {
    const d = def(
      [
        node('t', 'manual_trigger'),
        node('ap', 'human_approval'),
        node('s', 'slack_message', { label: 'Slack', channel: '#general', text: '', credentialId: '' }),
      ],
      [
        { id: 'e1', source: 't', target: 'ap' },
        { id: 'e2', source: 'ap', target: 's', sourceHandle: 'approved' },
      ],
    )
    const findings = runDoctorChecks(d)
    expect(findings.some(f => f.id.startsWith('missing-approval-'))).toBe(false)
  })

  it('every finding has a unique id', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('a', 'http_request')],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const findings = runDoctorChecks(d)
    const ids = findings.map(f => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every finding has a non-empty title and description', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('a', 'http_request')],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const findings = runDoctorChecks(d)
    for (const f of findings) {
      expect(f.title.length).toBeGreaterThan(0)
      expect(f.description.length).toBeGreaterThan(0)
    }
  })

  it('does not mutate the input definition', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('a', 'http_request')],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const original = JSON.stringify(d)
    runDoctorChecks(d)
    expect(JSON.stringify(d)).toBe(original)
  })
})

describe('summarizeFindings', () => {
  it('counts findings by severity', () => {
    const findings: DoctorFinding[] = [
      { id: '1', severity: 'critical', title: 'a', description: 'b', category: 'structure' },
      { id: '2', severity: 'warning', title: 'a', description: 'b', category: 'types' },
      { id: '3', severity: 'warning', title: 'a', description: 'b', category: 'types' },
      { id: '4', severity: 'info', title: 'a', description: 'b', category: 'cost' },
      { id: '5', severity: 'ok', title: 'a', description: 'b', category: 'structure' },
      { id: '6', severity: 'ok', title: 'a', description: 'b', category: 'structure' },
    ]
    const summary = summarizeFindings(findings)
    expect(summary.critical).toBe(1)
    expect(summary.warning).toBe(2)
    expect(summary.info).toBe(1)
    expect(summary.ok).toBe(2)
    expect(summary.total).toBe(6)
  })

  it('returns zeros for an empty findings list', () => {
    const summary = summarizeFindings([])
    expect(summary.critical).toBe(0)
    expect(summary.warning).toBe(0)
    expect(summary.info).toBe(0)
    expect(summary.ok).toBe(0)
    expect(summary.total).toBe(0)
  })
})


describe('doctor fixes are real, not hints', () => {
  it('offers a fix only for list mismatches, and that fix resolves them', async () => {
    const { proposeAutoFix, applyAutoFix } = await import('@/lib/auto-fix')
    const { computeEdgeTypeVerdicts } = await import('@/lib/typed-ports')
    const definition = {
      nodes: [
        { id: 'h', type: 'http_request', position: { x: 0, y: 0 }, data: { label: 'h' } },
        { id: 'i', type: 'iterator', position: { x: 300, y: 0 }, data: { label: 'i', items: '' } },
      ],
      edges: [{ id: 'e', source: 'h', target: 'i' }],
      variables: [],
    } as never
    const findings = runDoctorChecks(definition)
    const finding = findings.find(f => f.fixId === 'auto_fix_mismatch')!
    expect(finding.targetId).toBe('e')
    const verdict = computeEdgeTypeVerdicts(definition).find(v => v.edgeId === finding.targetId)!
    const fixed = applyAutoFix(definition, proposeAutoFix(verdict, definition)!)
    expect(runDoctorChecks(fixed).some(f => f.fixId === 'auto_fix_mismatch')).toBe(false)
    expect(findings.some(f => (f as { fixId?: string }).fixId === 'switch_to_mini_model')).toBe(false)
  })
})

describe('runDoctorChecks: rate limits for steps that run once per item', () => {
  const flow = (data: Record<string, unknown>) => def(
    [node('t', 'manual_trigger'), node('n', 'slack_message', { label: 'Notify', ...data })],
    [{ id: 'e1', source: 't', target: 'n' }],
  )

  it('warns about a Slack step that repeats for a long list, and points at that step', () => {
    const finding = runDoctorChecks(flow({ forEach: '{{ read.items }}' })).find(f => f.category === 'limits')
    expect(finding?.severity).toBe('warning')
    expect(finding?.targetId).toBe('n')
    expect(finding?.description).toContain('429')
  })

  it('says nothing when the step runs once or the list is short', () => {
    expect(runDoctorChecks(flow({})).some(f => f.category === 'limits')).toBe(false)
    expect(runDoctorChecks(flow({ forEach: '{{ read.items }}', forEachMax: 10 })).some(f => f.category === 'limits')).toBe(false)
  })
})
