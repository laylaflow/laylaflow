/**
 * Smart Next-Node Suggestions — rule table.
 *
 * Confirms suggestNextNodes returns the right ranked suggestions for
 * common node types, returns [] for unknown types and null selection,
 * respects the maxSuggestions cap, and that every suggested type is a
 * real, addable node in the NODE_CATEGORIES registry.
 */
import { describe, it, expect } from 'bun:test'
import { suggestNextNodes, knownNextNodePairs } from '@/lib/next-node-rules'
import { NODE_CATEGORIES } from '@/lib/node-config'
import type { WorkflowNode } from '@/lib/types'

function node(id: string, type: WorkflowNode['type']): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, data: {} }
}

/** The set of valid (non-hidden) node types in the registry. */
const VALID_TYPES = new Set<string>(
  NODE_CATEGORIES.flatMap(c => c.nodeTypes.filter(nt => !nt.hidden).map(nt => nt.type))
)

describe('suggestNextNodes', () => {
  it('returns an empty array when no node is selected', () => {
    expect(suggestNextNodes(null)).toEqual([])
  })

  it('returns an empty array for an unknown / legacy node type', () => {
    // 'action' is hidden in the registry; not in NEXT_NODE_RULES.
    expect(suggestNextNodes(node('a', 'action'))).toEqual([])
    // 'totally_made_up' has no rules at all.
    const fake = node('x', 'totally_made_up_type' as WorkflowNode['type'])
    expect(suggestNextNodes(fake)).toEqual([])
  })

  it('returns ranked suggestions for webhook_trigger', () => {
    const suggestions = suggestNextNodes(node('w', 'webhook_trigger'))
    expect(suggestions.length).toBeGreaterThan(0)
    expect(suggestions.length).toBeLessThanOrEqual(3)
    // First suggestion should be condition (priority 1).
    expect(suggestions[0].type).toBe('condition')
    expect(suggestions[0].priority).toBe(1)
    // Priorities should be in ascending order.
    for (let i = 1; i < suggestions.length; i++) {
      expect(suggestions[i].priority).toBeGreaterThan(suggestions[i - 1].priority)
    }
  })

  it('returns ranked suggestions for manual_trigger', () => {
    const suggestions = suggestNextNodes(node('t', 'manual_trigger'))
    expect(suggestions[0].type).toBe('http_request')
  })

  it('returns ranked suggestions for ai_agent', () => {
    const suggestions = suggestNextNodes(node('a', 'ai_agent'))
    expect(suggestions[0].type).toBe('set_variable')
    // Second should mention human_approval (the "review AI output" pattern).
    expect(suggestions.some(s => s.type === 'human_approval')).toBe(true)
  })

  it('returns ranked suggestions for http_request', () => {
    const suggestions = suggestNextNodes(node('h', 'http_request'))
    expect(suggestions[0].type).toBe('set_variable')
  })

  it('respects the maxSuggestions cap', () => {
    // webhook_trigger has 3 rules; asking for 2 should return 2.
    const suggestions = suggestNextNodes(node('w', 'webhook_trigger'), 2)
    expect(suggestions).toHaveLength(2)
    // Asking for 1 returns 1.
    expect(suggestNextNodes(node('w', 'webhook_trigger'), 1)).toHaveLength(1)
  })

  it('every suggested type is a valid, addable node in the registry', () => {
    // For every entry in the rules table, every suggested type must be
    // a non-hidden node type in NODE_CATEGORIES — otherwise clicking
    // accept would fail because resolveCanvasDropConfig would return
    // null.
    const pairs = knownNextNodePairs()
    expect(pairs.length).toBeGreaterThan(0)
    for (const { selectedType, suggestedType } of pairs) {
      expect(VALID_TYPES.has(suggestedType)).toBe(true)
      // Selected types can be hidden legacy types (e.g. 'trigger'),
      // that's fine; we just need the suggested types to be addable.
      void selectedType
    }
  })

  it('every suggestion has a non-empty reason', () => {
    const pairs = knownNextNodePairs()
    for (const { selectedType } of pairs) {
      const suggestions = suggestNextNodes(node('s', selectedType as WorkflowNode['type']), 10)
      for (const s of suggestions) {
        expect(s.reason.length).toBeGreaterThan(0)
      }
    }
  })

  it('knownNextNodePairs lists at least one suggestion for every common node type', () => {
    // The rules table should cover the most common node types users
    // would select. Spot-check a representative sample.
    const pairs = knownNextNodePairs()
    const selectedTypes = new Set(pairs.map(p => p.selectedType))
    expect(selectedTypes.has('webhook_trigger')).toBe(true)
    expect(selectedTypes.has('manual_trigger')).toBe(true)
    expect(selectedTypes.has('http_request')).toBe(true)
    expect(selectedTypes.has('ai_agent')).toBe(true)
    expect(selectedTypes.has('condition')).toBe(true)
    expect(selectedTypes.has('set_variable')).toBe(true)
    expect(selectedTypes.has('human_approval')).toBe(true)
  })
})
