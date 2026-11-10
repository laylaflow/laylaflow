/**
 * AI Next-Node Suggestions — prompt + response parser tests.
 *
 * Confirms buildAiNextNodePrompt produces a constrained prompt that
 * includes the selected node's id, type, and label, includes the
 * existing workflow context, and respects the endpoint's node type
 * allowlist. Confirms extractAiNextNodes correctly skips the selected
 * node + any auto-inserted trigger/approval nodes and returns the
 * first 3 candidate suggestions.
 *
 * The actual AI call (requestAiNextNodeSuggestions) is async and
 * integration-level; it's exercised by the existing AI-generation tests.
 * This file locks in the pure helpers so a refactor cannot silently
 * change the prompt contract or the extraction rules.
 */
import { describe, it, expect } from 'bun:test'
import { buildAiNextNodePrompt, extractAiNextNodes } from '@/lib/ai-next-node'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], data: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } }
}

function def(nodes: WorkflowNode[], edges: { id: string; source: string; target: string }[] = []): WorkflowDefinition {
  return { nodes, edges, variables: [] }
}

describe('buildAiNextNodePrompt', () => {
  it('includes the selected node id and type', () => {
    const selected = node('w', 'webhook_trigger', { label: 'Stripe webhook' })
    const prompt = buildAiNextNodePrompt(selected, def([selected]))
    expect(prompt).toContain('w')
    expect(prompt).toContain('webhook_trigger')
  })

  it('includes the selected node label', () => {
    const selected = node('w', 'webhook_trigger', { label: 'Stripe webhook' })
    const prompt = buildAiNextNodePrompt(selected, def([selected]))
    expect(prompt).toContain('Stripe webhook')
  })

  it('includes a summary of the existing workflow nodes', () => {
    const selected = node('w', 'webhook_trigger')
    const other = node('c', 'condition', { label: 'Amount > 1000' })
    const prompt = buildAiNextNodePrompt(selected, def([selected, other]))
    expect(prompt).toContain('webhook_trigger')
    expect(prompt).toContain('condition')
    expect(prompt).toContain('Amount > 1000')
  })

  it('includes a summary of the existing edges', () => {
    const selected = node('w', 'webhook_trigger')
    const other = node('c', 'condition')
    const prompt = buildAiNextNodePrompt(
      selected,
      def([selected, other], [{ id: 'e1', source: 'w', target: 'c' }]),
    )
    expect(prompt).toContain('w → c')
  })

  it('mentions the node type allowlist the endpoint enforces', () => {
    const selected = node('w', 'webhook_trigger')
    const prompt = buildAiNextNodePrompt(selected, def([selected]))
    expect(prompt).toContain('manual_trigger')
    expect(prompt).toContain('slack_message')
    expect(prompt).toContain('http_request')
    expect(prompt).toContain('openai_completion')
  })

  it('asks for 1-3 new nodes after the selected one', () => {
    const selected = node('w', 'webhook_trigger')
    const prompt = buildAiNextNodePrompt(selected, def([selected]))
    expect(prompt).toMatch(/1-3/i)
  })

  it('tells the AI to leave credentialId empty', () => {
    const selected = node('w', 'webhook_trigger')
    const prompt = buildAiNextNodePrompt(selected, def([selected]))
    expect(prompt.toLowerCase()).toContain('credentialid')
    expect(prompt.toLowerCase()).toContain('empty')
  })

  it('caps the workflow context summary to keep the prompt small', () => {
    const selected = node('w', 'webhook_trigger')
    // 20 nodes (n0..n19) + the selected node = 21 total. The prompt
    // takes the first 10 nodes — selected + n0..n8 — so n9 should NOT
    // appear, but n8 should.
    const many = Array.from({ length: 20 }, (_, i) => node(`n${i}`, 'http_request'))
    const prompt = buildAiNextNodePrompt(selected, def([selected, ...many]))
    expect(prompt).toContain('n0')
    expect(prompt).toContain('n8')
    expect(prompt).not.toContain('n9')
    expect(prompt).not.toContain('n19')
  })
})

describe('extractAiNextNodes', () => {
  /** Build a synthetic AiGenerateResponse. */
  function response(nodes: WorkflowNode[], edges: { id: string; source: string; target: string }[] = []) {
    return {
      definition: { nodes, edges, variables: [] } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
  }

  it('returns an empty array when the AI workflow has no nodes', () => {
    expect(extractAiNextNodes(response([]), 'w')).toEqual([])
  })

  it('returns an empty array when the AI workflow only contains the selected node', () => {
    const selected = node('w', 'webhook_trigger')
    expect(extractAiNextNodes(response([selected]), 'w')).toEqual([])
  })

  it('returns the nodes after the selected one', () => {
    const selected = node('w', 'webhook_trigger')
    const first = node('n1', 'set_variable', { label: 'Extract amount' })
    const second = node('n2', 'condition', { label: 'Amount > 1000' })
    const result = extractAiNextNodes(response([selected, first, second], [
      { id: 'e1', source: 'w', target: 'n1' },
      { id: 'e2', source: 'n1', target: 'n2' },
    ]), 'w')
    expect(result).toHaveLength(2)
    expect(result[0].type).toBe('set_variable')
    expect(result[0].reason).toBe('Extract amount')
    expect(result[1].type).toBe('condition')
  })

  it('skips the manual_trigger the endpoint auto-inserts', () => {
    // When the AI doesn't echo the selected node, the endpoint may
    // insert a manual_trigger at the start. We should treat all
    // non-context nodes as suggestions.
    const trigger = node('m', 'manual_trigger')
    const first = node('n1', 'http_request', { label: 'Fetch data' })
    const result = extractAiNextNodes(response([trigger, first], [
      { id: 'e1', source: 'm', target: 'n1' },
    ]), 'w')
    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('http_request')
  })

  it('skips human_approval nodes the endpoint auto-inserts before side-effects', () => {
    const selected = node('w', 'webhook_trigger')
    const approval = node('ap', 'human_approval')
    const slack = node('s', 'slack_message', { label: 'Alert on-call' })
    const result = extractAiNextNodes(response([selected, approval, slack], [
      { id: 'e1', source: 'w', target: 'ap' },
      { id: 'e2', source: 'ap', target: 's' },
    ]), 'w')
    expect(result).toHaveLength(1)
    expect(result[0].type).toBe('slack_message')
  })

  it('respects the maxSuggestions cap (default 3)', () => {
    const selected = node('w', 'webhook_trigger')
    const candidates = Array.from({ length: 6 }, (_, i) =>
      node(`n${i}`, 'set_variable', { label: `Step ${i}` }),
    )
    const result = extractAiNextNodes(response([selected, ...candidates]), 'w')
    expect(result).toHaveLength(3)
  })

  it('respects an explicit maxSuggestions cap', () => {
    const selected = node('w', 'webhook_trigger')
    const candidates = Array.from({ length: 5 }, (_, i) =>
      node(`n${i}`, 'set_variable', { label: `Step ${i}` }),
    )
    const result = extractAiNextNodes(response([selected, ...candidates]), 'w', 2)
    expect(result).toHaveLength(2)
  })

  it('uses the node label as the reason (the AI returns no separate reason field)', () => {
    const selected = node('w', 'webhook_trigger')
    const first = node('n1', 'http_request', { label: 'Fetch user data' })
    const result = extractAiNextNodes(response([selected, first], [
      { id: 'e1', source: 'w', target: 'n1' },
    ]), 'w')
    expect(result[0].reason).toBe('Fetch user data')
  })

  it('falls back to the node type config label when data.label is missing', () => {
    const selected = node('w', 'webhook_trigger')
    // No label in data; should fall back to the config label.
    const first: WorkflowNode = { id: 'n1', type: 'http_request', position: { x: 0, y: 0 }, data: {} }
    const result = extractAiNextNodes(response([selected, first], [
      { id: 'e1', source: 'w', target: 'n1' },
    ]), 'w')
    expect(result[0].reason).toBe('HTTP Request')
  })

  it('priorities are sequential starting from 1', () => {
    const selected = node('w', 'webhook_trigger')
    const candidates = Array.from({ length: 3 }, (_, i) =>
      node(`n${i}`, 'set_variable', { label: `Step ${i}` }),
    )
    const result = extractAiNextNodes(response([selected, ...candidates]), 'w')
    expect(result.map(r => r.priority)).toEqual([1, 2, 3])
  })
})
