/**
 * AI auto-fix — pure helper tests.
 *
 * Confirms buildAiAutoFixPrompt produces a constrained prompt describing
 * the source/target mismatch, and that extractIntermediaryFromAiResponse
 * correctly skips the auto-inserted trigger and any approval nodes to
 * return the AI-generated intermediary node.
 *
 * The actual AI call (requestAiAutoFix) is async and integration-level;
 * it is exercised by the existing AI-generation tests in the repo. This
 * file locks in the pure logic so a refactor cannot silently change the
 * prompt contract or the extraction rules.
 */
import { describe, it, expect } from 'bun:test'
import {
  buildAiAutoFixPrompt,
  extractIntermediaryFromAiResponse,
  buildAiAutoFixProposal,
} from '@/lib/ai-auto-fix'
import type { EdgeTypeVerdict } from '@/lib/typed-ports'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

function mismatch(edgeId: string, sourceType: string, targetType: string): EdgeTypeVerdict {
  return {
    edgeId,
    verdict: 'mismatch',
    sourceType: sourceType as EdgeTypeVerdict['sourceType'],
    targetType: targetType as EdgeTypeVerdict['targetType'],
    reason: `Expected ${targetType}, source emits ${sourceType}`,
  }
}

function node(id: string, type: string, data: Record<string, unknown> = {}): WorkflowNode {
  return { id, type: type as WorkflowNode['type'], position: { x: 0, y: 0 }, data }
}

describe('buildAiAutoFixPrompt', () => {
  it('includes the source and target node types', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const source = node('s', 'webhook_trigger', { label: 'Stripe' })
    const target = node('t', 'openai_completion', { label: 'GPT-4' })
    const prompt = buildAiAutoFixPrompt(verdict, source, target)
    expect(prompt).toContain('webhook_trigger')
    expect(prompt).toContain('openai_completion')
    expect(prompt).toContain('Stripe')
    expect(prompt).toContain('GPT-4')
  })

  it('includes the source and target types from the verdict', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const source = node('s', 'webhook_trigger', { label: 'Stripe' })
    const target = node('t', 'openai_completion', { label: 'GPT-4' })
    const prompt = buildAiAutoFixPrompt(verdict, source, target)
    expect(prompt).toContain('"event"')
    expect(prompt).toContain('"string"')
  })

  it('includes the mismatch reason', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const source = node('s', 'webhook_trigger')
    const target = node('t', 'openai_completion')
    const prompt = buildAiAutoFixPrompt(verdict, source, target)
    expect(prompt).toContain(verdict.reason)
  })

  it('asks for a 3-node workflow with a single intermediary transform node', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const source = node('s', 'webhook_trigger')
    const target = node('t', 'openai_completion')
    const prompt = buildAiAutoFixPrompt(verdict, source, target)
    expect(prompt.toLowerCase()).toContain('3-node workflow')
    expect(prompt.toLowerCase()).toContain('intermediary')
    expect(prompt.toLowerCase()).toContain('set_variable')
    expect(prompt.toLowerCase()).toContain('mapper')
  })

  it('truncates very long prompts to MAX_PROMPT_CHARS', () => {
    const verdict = mismatch('e1', 'event', 'string')
    // Build a source with a 5000-char label to force truncation.
    const longLabel = 'a'.repeat(5000)
    const source = node('s', 'webhook_trigger', { label: longLabel })
    const target = node('t', 'openai_completion')
    const prompt = buildAiAutoFixPrompt(verdict, source, target)
    expect(prompt.length).toBeLessThanOrEqual(2000)
  })
})

describe('extractIntermediaryFromAiResponse', () => {
  it('returns null when the AI workflow has no non-context nodes', () => {
    const response = {
      definition: {
        nodes: [node('m', 'manual_trigger')],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    expect(extractIntermediaryFromAiResponse(response)).toBeNull()
  })

  it('returns the only non-trigger, non-approval node', () => {
    const response = {
      definition: {
        nodes: [
          node('m', 'manual_trigger'),
          node('inter', 'set_variable', { label: 'Format', variableName: 'formatted', value: 'x' }),
        ],
        edges: [{ id: 'e1', source: 'm', target: 'inter' }],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    const intermediary = extractIntermediaryFromAiResponse(response)
    expect(intermediary).not.toBeNull()
    expect(intermediary!.id).toBe('inter')
    expect(intermediary!.type).toBe('set_variable')
  })

  it('skips human_approval nodes that the endpoint auto-inserted before side-effect targets', () => {
    const response = {
      definition: {
        nodes: [
          node('m', 'manual_trigger'),
          node('approval', 'human_approval'),
          node('inter', 'mapper', { mapping: '{"text":"text"}' }),
          node('slack', 'slack_message'),
        ],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [{ nodeId: 'slack', label: 'slack', type: 'slack_message' }],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    const intermediary = extractIntermediaryFromAiResponse(response)
    expect(intermediary).not.toBeNull()
    // The first non-context node should be the mapper, not the approval.
    expect(intermediary!.type).toBe('mapper')
  })

  it('returns the first candidate when multiple intermediaries exist', () => {
    const response = {
      definition: {
        nodes: [
          node('m', 'manual_trigger'),
          node('first', 'set_variable', { variableName: 'a', value: '1' }),
          node('second', 'mapper', { mapping: '{}' }),
        ],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    const intermediary = extractIntermediaryFromAiResponse(response)
    expect(intermediary!.id).toBe('first')
  })
})

describe('AI bridge safety', () => {
  const wrap = (nodes: WorkflowNode[]) => ({
    definition: { nodes, edges: [], variables: [] } as WorkflowDefinition,
    reviewRequired: [], configurationWarnings: [], saved: false, executed: false,
  })

  it('rejects side-effect nodes and the target type even when the model returns them', () => {
    expect(extractIntermediaryFromAiResponse(wrap([
      node('m', 'manual_trigger'),
      node('h', 'http_request', { url: 'https://example.com' }),
      node('s', 'slack_message', { channel: '#a', text: 'b' }),
      node('r', 'rag_query', { query: 'q' }),
    ]))).toBeNull()
  })

  it('rejects transform nodes without the settings their executor requires', () => {
    expect(extractIntermediaryFromAiResponse(wrap([
      node('a', 'formula', {}), node('b', 'set_variable', { label: 'x' }), node('c', 'mapper', {}), node('d', 'code', { code: '  ' }),
    ]))).toBeNull()
    expect(extractIntermediaryFromAiResponse(wrap([
      node('a', 'formula', {}), node('b', 'formula', { expression: '$.x' }),
    ]))!.id).toBe('b')
  })

  it('prompt tells the model the exact reference syntax for the real source node', () => {
    const prompt = buildAiAutoFixPrompt(mismatch('e1', 'object', 'array'), node('http-1', 'http_request'), node('it', 'iterator'))
    expect(prompt).toContain('$["http-1"]')
  })
})

describe('buildAiAutoFixProposal', () => {
  it('returns null when the AI response has no intermediary', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'w', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'o', type: 'openai_completion', position: { x: 200, y: 100 }, data: {} },
      ],
      edges: [{ id: 'e1', source: 'w', target: 'o' }],
      variables: [],
    }
    const response = {
      definition: {
        nodes: [node('m', 'manual_trigger')],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    expect(buildAiAutoFixProposal(verdict, definition, response)).toBeNull()
  })

  it('returns a proposal with the intermediary re-id-ed and placed at the midpoint', () => {
    const verdict = mismatch('e1', 'event', 'string')
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'w', type: 'webhook_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'o', type: 'openai_completion', position: { x: 200, y: 100 }, data: {} },
      ],
      edges: [{ id: 'e1', source: 'w', target: 'o' }],
      variables: [],
    }
    const response = {
      definition: {
        nodes: [
          node('m', 'manual_trigger'),
          node('ai-inter', 'set_variable', { label: 'AI-suggested', variableName: 'v', value: '' }),
        ],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    const proposal = buildAiAutoFixProposal(verdict, definition, response)
    expect(proposal).not.toBeNull()
    expect(proposal!.node.type).toBe('set_variable')
    // The id should be re-generated so it doesn't collide.
    expect(proposal!.node.id).not.toBe('ai-inter')
    // Position should be at the midpoint of source and target.
    expect(proposal!.node.position.x).toBe(100)
    expect(proposal!.node.position.y).toBe(50)
    // The proposal should re-wire the edges.
    expect(proposal!.removeEdgeIds).toEqual(['e1'])
    expect(proposal!.addEdges).toHaveLength(2)
    expect(proposal!.addEdges[0].source).toBe('w')
    expect(proposal!.addEdges[0].target).toBe(proposal!.node.id)
    expect(proposal!.addEdges[1].source).toBe(proposal!.node.id)
    expect(proposal!.addEdges[1].target).toBe('o')
  })

  it('returns null when the mismatched edge id is missing', () => {
    const verdict = mismatch('does-not-exist', 'event', 'string')
    const definition: WorkflowDefinition = {
      nodes: [node('w', 'webhook_trigger'), node('o', 'openai_completion')],
      edges: [{ id: 'e1', source: 'w', target: 'o' }],
      variables: [],
    }
    const response = {
      definition: {
        nodes: [node('m', 'manual_trigger'), node('inter', 'set_variable')],
        edges: [],
        variables: [],
      } as WorkflowDefinition,
      reviewRequired: [],
      configurationWarnings: [],
      saved: false,
      executed: false,
    }
    expect(buildAiAutoFixProposal(verdict, definition, response)).toBeNull()
  })
})
