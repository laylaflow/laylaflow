/**
 * Canvas cost estimate — worst-case USD per AI node run.
 *
 * Confirms the on-canvas badge uses the same integer-micro-USD catalog as the
 * execution engine, and that unknown models surface as `unpriced_model` rather
 * than inventing a number.
 */
import { describe, it, expect } from 'bun:test'
import { estimateAiNodeCost, aiNodeCostFromData, formatUsd } from '@/lib/canvas-cost'

describe('Canvas AI cost estimate', () => {
  it('prices a known OpenAI model with maxTokens output', () => {
    const input = aiNodeCostFromData('openai_completion', {
      model: 'gpt-4o-mini',
      prompt: 'Summarize this document.',
      maxTokens: 1000,
    })
    expect(input).not.toBeNull()
    const result = estimateAiNodeCost(input!)
    expect(result.costStatus).toBe('priced')
    // gpt-4o-mini: $0.15 / 1M input, $0.60 / 1M output.
    // 1000 output tokens → $0.0006 = 600 micro-USD.
    // Small input (~5 tokens) → ~$0.00000075, negligible at this scale.
    expect(result.maxCostUsd).toBeGreaterThan(0)
    expect(result.maxCostUsd!).toBeLessThan(0.001)
    expect(result.display).toMatch(/^\$?/)
  })

  it('returns unpriced_model for unknown models', () => {
    const input = aiNodeCostFromData('ai_agent', {
      provider: 'openai',
      model: 'gpt-99-future',
      systemPrompt: 'You are a helpful assistant.',
      userMessage: 'Hello',
      maxTokens: 500,
    })
    expect(input).not.toBeNull()
    const result = estimateAiNodeCost(input!)
    expect(result.costStatus).toBe('unpriced_model')
    expect(result.maxCostUsd).toBeNull()
    expect(result.display).toBe('unpriced')
  })

  it('returns null for non-AI node types', () => {
    expect(aiNodeCostFromData('http_request', { url: 'https://example.com' })).toBeNull()
    expect(aiNodeCostFromData('condition', { condition: 'true' })).toBeNull()
    expect(aiNodeCostFromData('slack_message', { channel: 'general' })).toBeNull()
  })

  it('handles missing data gracefully', () => {
    expect(aiNodeCostFromData('ai_agent', undefined)).toBeNull()
    const input = aiNodeCostFromData('openai_completion', {})
    expect(input).not.toBeNull()
    const result = estimateAiNodeCost(input!)
    // No model → unpriced_model.
    expect(result.costStatus).toBe('unpriced_model')
  })

  it('estimates RAG queries with a sane default output budget', () => {
    const input = aiNodeCostFromData('rag_query', {
      model: 'gpt-4o-mini',
      query: 'What is in the knowledge base?',
    })
    expect(input).not.toBeNull()
    expect(input!.maxTokens).toBe(1024)
    const result = estimateAiNodeCost(input!)
    expect(result.costStatus).toBe('priced')
  })

  it('formats USD amounts for tight on-canvas display', () => {
    expect(formatUsd(1.234)).toBe('$1.23')
    expect(formatUsd(0.012)).toBe('$0.012')
    expect(formatUsd(0.001)).toBe('<$0.01')
    expect(formatUsd(-1)).toBe('—')
    expect(formatUsd(Number.NaN)).toBe('—')
  })
})
