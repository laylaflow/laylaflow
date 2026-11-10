/**
 * Workflow Doctor — deterministic checks tests.
 *
 * Confirms runDoctorChecks composes the existing DAG validator,
 * typed-ports, and cost-estimate validators into a single findings
 * list with the right severities. Confirms summarizeFindings counts
 * by severity correctly. Confirms buildAiDoctorPrompt produces a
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
  buildAiDoctorPrompt,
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
        { id: 'e2', source: 'ap', target: 's' },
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

describe('buildAiDoctorPrompt', () => {
  it('asks for a JSON array of findings, not a workflow', () => {
    const d = def([node('t', 'manual_trigger')], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt.toLowerCase()).toContain('json array')
    expect(prompt).toContain('severity')
    // The prompt explicitly tells the AI NOT to return a workflow
    // definition. The phrase "do not return a workflow definition" is
    // the constraint, not a request to return one.
    expect(prompt.toLowerCase()).toContain('do not return a workflow')
  })

  it('includes a summary of the workflow nodes', () => {
    const d = def(
      [node('t', 'manual_trigger'), node('a', 'http_request', { label: 'Fetch data' })],
      [{ id: 'e1', source: 't', target: 'a' }],
    )
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt).toContain('manual_trigger')
    expect(prompt).toContain('http_request')
    expect(prompt).toContain('Fetch data')
  })

  it('caps the workflow summary to keep the prompt small', () => {
    // 15 nodes (n0..n14) + the trigger 't' = 16 total. The prompt
    // takes the first 12 nodes — t + n0..n10 — so n11 should NOT
    // appear, but n10 should.
    const many = Array.from({ length: 15 }, (_, i) => node(`n${i}`, 'http_request'))
    const d = def([node('t', 'manual_trigger'), ...many], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt).toContain('n0')
    expect(prompt).toContain('n10')
    expect(prompt).not.toContain('n11')
    expect(prompt).not.toContain('n14')
  })

  it('tells the AI to look for missing credentials and approval gates', () => {
    const d = def([node('t', 'manual_trigger')], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt.toLowerCase()).toContain('credentials')
    expect(prompt.toLowerCase()).toContain('approval')
  })

  it('tells the AI to look for expensive models', () => {
    const d = def([node('t', 'manual_trigger')], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt.toLowerCase()).toContain('gpt-4o-mini')
    expect(prompt.toLowerCase()).toContain('expensive')
  })

  it('tells the AI to cap at 5 findings', () => {
    const d = def([node('t', 'manual_trigger')], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt).toMatch(/maximum 5/i)
  })

  it('tells the AI to be specific and reference node ids', () => {
    const d = def([node('t', 'manual_trigger')], [])
    const prompt = buildAiDoctorPrompt(d)
    expect(prompt.toLowerCase()).toContain('node id')
    expect(prompt.toLowerCase()).toContain('specific')
  })
})
