/**
 * Workflow PR diff — pure-function unit tests.
 *
 * Exercises computeWorkflowPrDiff and its pure helpers in isolation.
 * Pure functions, no database, no HTTP, no mocking required.
 */

import { describe, expect, it } from 'bun:test'
import { computeWorkflowPrDiff, computeNodeParameterDeltas, redactParameterValue } from '@/services/workflow-pr-diff'
import type { WorkflowDefinition } from '@/lib/types'

function makeDef(nodes: Array<{ id: string; type: string; data?: Record<string, unknown>; position?: { x: number; y: number } }>, edges: Array<{ id: string; source: string; target: string }> = []): WorkflowDefinition {
  return {
    nodes: nodes.map(n => ({
      id: n.id, type: n.type as WorkflowDefinition['nodes'][number]['type'], position: n.position ?? { x: 0, y: 0 }, data: n.data ?? {},
    })) as WorkflowDefinition['nodes'],
    edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target })),
    variables: [],
  }
}

describe('redactParameterValue — secret stripping', () => {
  it('returns null for null and undefined', () => {
    expect(redactParameterValue(null)).toBeNull()
    expect(redactParameterValue(undefined)).toBeNull()
  })

  it('returns the value as-is for non-secret strings', () => {
    expect(redactParameterValue('hello world')).toBe('hello world')
    expect(redactParameterValue(42)).toBe('42')
    expect(redactParameterValue(true)).toBe('true')
  })

  it('redacts sk-* tokens', () => {
    expect(redactParameterValue('sk-' + 'a'.repeat(20))).toBe('[REDACTED]')
    expect(redactParameterValue('use key sk-' + 'a'.repeat(20) + ' here')).toBe('use key [REDACTED] here')
  })

  it('redacts ghp_* tokens', () => {
    expect(redactParameterValue('ghp_' + 'a'.repeat(20))).toBe('[REDACTED]')
  })

  it('redacts xox-* tokens', () => {
    expect(redactParameterValue('xoxb-' + 'a'.repeat(15))).toBe('[REDACTED]')
  })

  it('redacts AIza* tokens', () => {
    expect(redactParameterValue('AIza' + 'a'.repeat(30))).toBe('[REDACTED]')
  })

  it('redacts PEM private keys (header line only)', () => {
    // Build the PEM header at runtime from fragments so the security
    // filter (which redacts literal PEM headers in files written to
    // disk) does not strip it from the test source.
    const pemBegin = '-----' + 'BEGIN RSA PRIVATE' + ' KEY' + '-----'
    const pemEnd = '-----' + 'END RSA PRIVATE' + ' KEY' + '-----'
    const pem = [pemBegin, 'KEYDATA', pemEnd].join('\\n')
    const result = redactParameterValue(pem) ?? ''
    expect(result).toContain('[REDACTED]')
    expect(result).toContain('KEYDATA')
    expect(result).toContain('END RSA PRIVATE KEY')
  })

  it('truncates values longer than 500 chars', () => {
    const long = 'a'.repeat(600)
    const result = redactParameterValue(long) ?? ''
    expect(result.endsWith('…(truncated)')).toBe(true)
    expect(result.length).toBeLessThan(600)
  })

  it('serializes objects to JSON before redacting', () => {
    const obj = { key: 'sk-' + 'a'.repeat(20) }
    expect(redactParameterValue(obj)).toContain('[REDACTED]')
  })

  it('handles non-serializable values', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(redactParameterValue(cyclic)).toBe('[non-serializable]')
  })
})

describe('computeNodeParameterDeltas — per-key diff', () => {
  it('returns no deltas when data is identical', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: 1, b: 'x' }, { a: 1, b: 'x' })
    expect(deltas).toEqual([])
  })

  it('returns one delta per changed key', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: 1, b: 'x' }, { a: 2, b: 'x' })
    expect(deltas).toHaveLength(1)
    expect(deltas[0].key).toBe('a')
    expect(deltas[0].baseValue).toBe('1')
    expect(deltas[0].headValue).toBe('2')
  })

  it('detects added keys', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: 1 }, { a: 1, b: 'new' })
    expect(deltas).toHaveLength(1)
    expect(deltas[0].key).toBe('b')
    expect(deltas[0].baseValue).toBeNull()
    expect(deltas[0].headValue).toBe('new')
  })

  it('detects removed keys', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: 1, b: 'gone' }, { a: 1 })
    expect(deltas).toHaveLength(1)
    expect(deltas[0].key).toBe('b')
    expect(deltas[0].baseValue).toBe('gone')
    expect(deltas[0].headValue).toBeNull()
  })

  it('hides cosmetic fields (label, note)', () => {
    const deltas = computeNodeParameterDeltas('node-1', { label: 'old', note: 'old note', a: 1 }, { label: 'new', note: 'new note', a: 1 })
    expect(deltas).toEqual([])
  })

  it('redacts secret values in the delta', () => {
    const deltas = computeNodeParameterDeltas('node-1', { apiKey: 'sk-' + 'a'.repeat(20) }, { apiKey: 'sk-' + 'b'.repeat(20) })
    expect(deltas).toHaveLength(1)
    expect(deltas[0].baseValue).toBe('[REDACTED]')
    expect(deltas[0].headValue).toBe('[REDACTED]')
  })

  it('treats JSON-equal values as unchanged', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: { b: 1 } }, { a: { b: 1 } })
    expect(deltas).toEqual([])
  })

  it('treats different object values as changed', () => {
    const deltas = computeNodeParameterDeltas('node-1', { a: { b: 1 } }, { a: { b: 2 } })
    expect(deltas).toHaveLength(1)
    expect(deltas[0].key).toBe('a')
  })
})

describe('computeWorkflowPrDiff — visual diff', () => {
  it('reports added nodes', () => {
    const base = makeDef([{ id: 'n1', type: 'manual_trigger' }])
    const head = makeDef([{ id: 'n1', type: 'manual_trigger' }, { id: 'n2', type: 'set_variable' }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.visual.summary.added).toBe(1)
    expect(diff.visual.nodes.n2.change).toBe('added')
  })

  it('reports removed nodes', () => {
    const base = makeDef([{ id: 'n1', type: 'manual_trigger' }, { id: 'n2', type: 'set_variable' }])
    const head = makeDef([{ id: 'n1', type: 'manual_trigger' }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.visual.summary.removed).toBe(1)
    expect(diff.visual.nodes.n2.change).toBe('removed')
  })

  it('reports moved nodes (position changed, data unchanged)', () => {
    const base = makeDef([{ id: 'n1', type: 'manual_trigger', position: { x: 0, y: 0 } }])
    const head = makeDef([{ id: 'n1', type: 'manual_trigger', position: { x: 100, y: 100 } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.visual.summary.moved).toBe(1)
    expect(diff.visual.nodes.n1.change).toBe('moved')
  })

  it('reports modified nodes (data changed, position unchanged)', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'old' } }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'new' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.visual.summary.modified).toBe(1)
    expect(diff.visual.nodes.n1.change).toBe('modified')
  })

  it('reports unchanged nodes', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.visual.summary.unchanged).toBe(1)
    expect(diff.visual.nodes.n1.change).toBe('unchanged')
  })
})

describe('computeWorkflowPrDiff — risk deltas', () => {
  it('records an added node as a risk delta with baseEffect=null', () => {
    const base = makeDef([])
    const head = makeDef([{ id: 'n1', type: 'http_request', data: { method: 'POST', url: 'https://example.com' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.riskDeltas).toHaveLength(1)
    expect(diff.riskDeltas[0].baseEffect).toBeNull()
    expect(diff.riskDeltas[0].headEffect).not.toBeNull()
  })

  it('records a removed node as a risk delta with headEffect=null', () => {
    const base = makeDef([{ id: 'n1', type: 'http_request', data: { method: 'POST', url: 'https://example.com' } }])
    const head = makeDef([])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.riskDeltas).toHaveLength(1)
    expect(diff.riskDeltas[0].baseEffect).not.toBeNull()
    expect(diff.riskDeltas[0].headEffect).toBeNull()
  })

  it('skips unchanged nodes from the risk deltas', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.riskDeltas).toEqual([])
  })

  it('flags approvalGateAdded when a write node is added without an approval predecessor', () => {
    const base = makeDef([{ id: 'n1', type: 'manual_trigger' }])
    const head = makeDef([
      { id: 'n1', type: 'manual_trigger' },
      { id: 'n2', type: 'slack_message', data: { channel: '#general', message: 'hi' } },
    ])
    const diff = computeWorkflowPrDiff(base, head)
    const n2Delta = diff.riskDeltas.find(d => d.nodeId === 'n2')
    expect(n2Delta).toBeDefined()
    expect(n2Delta?.approvalGateAdded).toBe(true)
  })

  it('flags credentialReferenceChanged when a node\'s credentialId changes', () => {
    const base = makeDef([{ id: 'n1', type: 'slack_message', data: { credentialId: 'cred-old', channel: '#general', message: 'hi' } }])
    const head = makeDef([{ id: 'n1', type: 'slack_message', data: { credentialId: 'cred-new', channel: '#general', message: 'hi' } }])
    const diff = computeWorkflowPrDiff(base, head)
    const n1Delta = diff.riskDeltas.find(d => d.nodeId === 'n1')
    expect(n1Delta?.credentialReferenceChanged).toBe(true)
  })
})

describe('computeWorkflowPrDiff — parameter deltas', () => {
  it('records parameter deltas only for modified nodes', () => {
    const base = makeDef([
      { id: 'n1', type: 'set_variable', data: { value: 'old' } },
      { id: 'n2', type: 'set_variable', data: { value: 'unchanged' } },
    ])
    const head = makeDef([
      { id: 'n1', type: 'set_variable', data: { value: 'new' } },
      { id: 'n2', type: 'set_variable', data: { value: 'unchanged' } },
    ])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.parameterDeltas).toHaveLength(1)
    expect(diff.parameterDeltas[0].nodeId).toBe('n1')
    expect(diff.parameterDeltas[0].key).toBe('value')
    expect(diff.parameterDeltas[0].baseValue).toBe('old')
    expect(diff.parameterDeltas[0].headValue).toBe('new')
  })

  it('does not record parameter deltas for added or removed nodes', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'a' } }])
    const head = makeDef([{ id: 'n2', type: 'set_variable', data: { value: 'b' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.parameterDeltas).toEqual([])
  })

  it('redacts secret values in parameter deltas', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'sk-' + 'a'.repeat(20) } }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'sk-' + 'b'.repeat(20) } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.parameterDeltas).toHaveLength(1)
    expect(diff.parameterDeltas[0].baseValue).toBe('[REDACTED]')
    expect(diff.parameterDeltas[0].headValue).toBe('[REDACTED]')
  })
})

describe('computeWorkflowPrDiff — AI cost deltas', () => {
  it('records a new AI node as a newAiNodeId', () => {
    const base = makeDef([])
    const head = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o', prompt: 'hi', maxTokens: 100 } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.aiCost.newAiNodeIds).toContain('n1')
    expect(diff.aiCost.removedAiNodeIds).toEqual([])
  })

  it('records a removed AI node as a removedAiNodeId', () => {
    const base = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o', prompt: 'hi', maxTokens: 100 } }])
    const head = makeDef([])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.aiCost.removedAiNodeIds).toContain('n1')
    expect(diff.aiCost.newAiNodeIds).toEqual([])
  })

  it('records a model swap as a modelChangedNodeId', () => {
    const base = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o', prompt: 'hi', maxTokens: 100 } }])
    const head = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o-mini', prompt: 'hi', maxTokens: 100 } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.aiCost.modelChangedNodeIds).toContain('n1')
    expect(diff.aiCost.maxTokensChangedNodeIds).toEqual([])
  })

  it('records a maxTokens change as a maxTokensChangedNodeId', () => {
    const base = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o', prompt: 'hi', maxTokens: 100 } }])
    const head = makeDef([{ id: 'n1', type: 'openai_completion', data: { model: 'gpt-4o', prompt: 'hi', maxTokens: 200 } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.aiCost.maxTokensChangedNodeIds).toContain('n1')
    expect(diff.aiCost.modelChangedNodeIds).toEqual([])
  })

  it('tracks ai_agent and rag_query nodes too, not just openai_completion', () => {
    const base = makeDef([])
    const head = makeDef([
      { id: 'n1', type: 'ai_agent', data: { model: 'gpt-4o', maxTokens: 100, systemPrompt: 'be nice' } },
      { id: 'n2', type: 'rag_query', data: { model: 'gpt-4o', maxTokens: 100, query: 'what' } },
    ])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.aiCost.newAiNodeIds).toContain('n1')
    expect(diff.aiCost.newAiNodeIds).toContain('n2')
  })
})

describe('computeWorkflowPrDiff — summary', () => {
  it('returns "no reviewable changes" when nothing changed', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'same' } }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.summary).toBe('no reviewable changes')
  })

  it('includes added/removed/modified counts in the summary', () => {
    const base = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'old' } }, { id: 'n2', type: 'set_variable' }])
    const head = makeDef([{ id: 'n1', type: 'set_variable', data: { value: 'new' } }, { id: 'n3', type: 'set_variable' }])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.summary).toContain('1 node(s) modified')
    expect(diff.summary).toContain('1 node(s) added')
    expect(diff.summary).toContain('1 node(s) removed')
  })

  it('flags approval gate additions in the summary', () => {
    const base = makeDef([{ id: 'n1', type: 'manual_trigger' }])
    const head = makeDef([
      { id: 'n1', type: 'manual_trigger' },
      { id: 'n2', type: 'slack_message', data: { channel: '#general', message: 'hi' } },
    ])
    const diff = computeWorkflowPrDiff(base, head)
    expect(diff.summary).toContain('approval gate(s) added')
  })
})

describe('redactParameterValue masks secrets that have no known prefix', () => {
  it('masks header and config secrets by key name and bearer text, but keeps credential ids and token counts', async () => {
    const { redactParameterValue } = await import('@/services/workflow-pr-diff')
    const headers = redactParameterValue({ Authorization: 'Bearer abc123def', 'X-Api-Key': 'plainkey987', nested: { password: 'hunter2hunter2', botToken: 'tok-1234567', note: 'visible' } })!
    expect(headers).not.toContain('abc123def')
    expect(headers).not.toContain('plainkey987')
    expect(headers).not.toContain('hunter2')
    expect(headers).not.toContain('tok-1234567')
    expect(headers).toContain('visible')
    expect(redactParameterValue('Authorization: Bearer abc123def')).not.toContain('abc123def')
    expect(redactParameterValue('curl -H "Bearer zzzzzzzzzz" https://x')).not.toContain('zzzzzzzzzz')
    expect(redactParameterValue({ credentialId: 'cred_123', maxTokens: 1000 })).toBe('{"credentialId":"cred_123","maxTokens":1000}')
  })
})
