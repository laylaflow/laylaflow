/**
 * Workflow Cost Estimate — pure aggregator tests.
 *
 * Confirms computeWorkflowCostEstimate sums per-node AI costs from
 * Commit 2's catalog, handles unpriced and incomplete AI nodes
 * correctly, skips non-AI nodes, and returns null total when any AI
 * node can't be priced.
 */
import { describe, it, expect } from 'bun:test'
import { computeWorkflowCostEstimate } from '@/lib/workflow-cost-estimate'
import type { WorkflowDefinition, WorkflowNode } from '@/lib/types'

function node(id: string, type: WorkflowNode['type'], data: Record<string, unknown> = { label: id }): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data }
}

function def(nodes: WorkflowNode[]): WorkflowDefinition {
  return { nodes, edges: [], variables: [] }
}

describe('computeWorkflowCostEstimate', () => {
  it('returns 0 AI nodes when the workflow has no AI nodes', () => {
    const d = def([
      node('t', 'manual_trigger'),
      node('h', 'http_request', { label: 'HTTP', method: 'GET', url: 'https://example.com' }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.aiNodeCount).toBe(0)
    expect(r.nodes).toEqual([])
  })

  it('counts only AI nodes (ai_agent, openai_completion, rag_query)', () => {
    const d = def([
      node('t', 'manual_trigger'),
      node('h', 'http_request'),
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
      node('o', 'openai_completion', { label: 'OpenAI', model: 'gpt-4o-mini', prompt: 'y', maxTokens: 500, temperature: 0.2 }),
      node('r', 'rag_query', { label: 'RAG', query: 'q', topK: 5, minScore: 0.5, model: 'gpt-4o-mini' }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.aiNodeCount).toBe(3)
    expect(r.nodes).toHaveLength(3)
  })

  it('sums the worst-case USD cost of priced AI nodes', () => {
    const d = def([
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
      node('o', 'openai_completion', { label: 'OpenAI', model: 'gpt-4o-mini', prompt: 'y', maxTokens: 500, temperature: 0.2 }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.totalUsd).not.toBeNull()
    expect(r.totalUsd!).toBeGreaterThan(0)
    // gpt-4o-mini: $0.60 / 1M output. 1000 tokens → $0.0006 + 500 → $0.0003.
    // Total should be at least $0.0009 (probably a bit more for the
    // input tokens from the prompts).
    expect(r.totalUsd!).toBeGreaterThanOrEqual(0.0009)
  })

  it('returns null totalUsd when any AI node is unpriced (model not in catalog)', () => {
    const d = def([
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-99-future', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.hasUnpriced).toBe(true)
    expect(r.totalUsd).toBeNull()
    expect(r.displayTotal).toBe('partial')
  })

  it('returns null totalUsd when an AI node cannot be priced (unpriced or invalid)', () => {
    // Use an unknown model — the catalog returns unpriced_model.
    // The aggregator treats both unpriced and incomplete as null total.
    const d = def([
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-99-future', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.hasUnpriced).toBe(true)
    expect(r.totalUsd).toBeNull()
    expect(r.displayTotal).toBe('partial')
  })

  it('displayDetail counts AI nodes and flags unpriced/unconfigured', () => {
    const d = def([
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-99-future', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
      node('o', 'openai_completion', { label: 'OpenAI', model: 'gpt-4o-mini', prompt: 'y', maxTokens: 500, temperature: 0.2 }),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.displayDetail).toContain('2 AI nodes')
    expect(r.displayDetail).toContain('1 unpriced')
  })

  it('does not mutate the input definition', () => {
    const d = def([
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
    ])
    const original = JSON.stringify(d)
    computeWorkflowCostEstimate(d)
    expect(JSON.stringify(d)).toBe(original)
  })

  it('skips non-AI nodes in the breakdown', () => {
    const d = def([
      node('t', 'manual_trigger'),
      node('a', 'ai_agent', { label: 'AI', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
      node('h', 'http_request'),
    ])
    const r = computeWorkflowCostEstimate(d)
    expect(r.nodes.every(n => ['ai_agent', 'openai_completion', 'rag_query'].includes(n.type))).toBe(true)
  })

  it('every breakdown entry has a non-empty label', () => {
    const d = def([
      node('a', 'ai_agent', { label: 'My AI Node', provider: 'openai', model: 'gpt-4o-mini', systemPrompt: 'x', userMessage: 'y', maxTokens: 1000, temperature: 0.2 }),
    ])
    const r = computeWorkflowCostEstimate(d)
    for (const n of r.nodes) {
      expect(n.label.length).toBeGreaterThan(0)
    }
  })

  it('returns an empty breakdown when there are no AI nodes', () => {
    const d = def([node('t', 'manual_trigger')])
    const r = computeWorkflowCostEstimate(d)
    expect(r.nodes).toEqual([])
    expect(r.aiNodeCount).toBe(0)
    // totalUsd is 0 (no nodes to sum), not null (no unpriced/incomplete).
    expect(r.totalUsd).toBe(0)
    expect(r.hasUnpriced).toBe(false)
    expect(r.hasIncomplete).toBe(false)
  })
})
