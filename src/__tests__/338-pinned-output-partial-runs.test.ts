/**
 * Pin Output on nodes: a pinned sample (stored as `data.pinned`, with the
 * `data.pinnedOutput` alias accepted) stands in for a node's output, so
 * single-node tests AND partial-run replays exercise later steps against
 * the pinned JSON without re-executing upstream AI/API nodes. Covers the
 * alias handling, the test-output precedence, the resume hash, and the
 * engine replay override.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  collectTestOutputs,
  getPinned,
  PIN_KEY,
  PIN_OUTPUT_KEY,
  pinOutput,
  unpinPatch,
  withoutPinned,
} from '@/lib/node-test'
import type { WorkflowDefinition } from '@/lib/types'

const read = (path: string) => readFileSync(path, 'utf8')

function node(id: string, type: WorkflowDefinition['nodes'][0]['type'], data: Record<string, unknown> = {}): WorkflowDefinition['nodes'][0] {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, ...data } }
}

describe('pinned output storage', () => {
  test('pins are objects on the node data; the alias is accepted', () => {
    const pinned = { found: true, value: 'x' }
    expect(getPinned({ data: { [PIN_KEY]: pinned } })).toEqual(pinned)
    expect(getPinned({ data: { [PIN_OUTPUT_KEY]: pinned } })).toEqual(pinned)
    expect(getPinned({ data: {} })).toBeNull()
    expect(getPinned({ data: { [PIN_KEY]: 'text' } })).toBeNull()
    expect(getPinned({ data: { [PIN_KEY]: [1, 2] } })).toBeNull()
    expect(getPinned(undefined)).toBeNull()
    expect(getPinned(null)).toBeNull()
  })

  test('the canonical `pinned` key wins over the alias when both exist', () => {
    expect(getPinned({ data: { [PIN_KEY]: { a: 1 }, [PIN_OUTPUT_KEY]: { b: 2 } } })).toEqual({ a: 1 })
  })

  test('pinOutput writes the canonical key and refuses non-objects and oversized pins', () => {
    const result = pinOutput({}, { a: 1 })
    expect(result).toEqual({ ok: true, data: { [PIN_KEY]: { a: 1 } } })
    expect(pinOutput({}, 'text').ok).toBe(false)
    expect(pinOutput({}, [1]).ok).toBe(false)
    expect(pinOutput({}, { big: 'x'.repeat(60_000) }).ok).toBe(false)
  })

  test('withoutPinned strips both keys; unpinPatch clears both', () => {
    const data = { userMessage: 'hi', [PIN_KEY]: { a: 1 }, [PIN_OUTPUT_KEY]: { b: 2 } }
    expect(withoutPinned(data)).toEqual({ userMessage: 'hi' })
    expect(unpinPatch()).toEqual({ [PIN_KEY]: undefined, [PIN_OUTPUT_KEY]: undefined })
  })
})

describe('single-node tests use the pinned output for upstream stand-ins', () => {
  test('collectTestOutputs prefers the pinned sample over the last run, alias included', () => {
    const def: WorkflowDefinition = {
      nodes: [
        node('t', 'webhook_trigger'),
        node('ai', 'ai_agent', { [PIN_KEY]: { response: 'pinned' } }),
        node('rag', 'rag_query', { [PIN_OUTPUT_KEY]: { answer: 'aliased' } }),
        node('plain', 'set_variable', { variableName: 'v' }),
        node('target', 'mapper'),
      ],
      edges: [],
      variables: [],
    }
    const outputs = collectTestOutputs(def, 'target', { ai: { response: 'from-run' }, plain: { value: 1 } })
    expect(outputs.ai).toEqual({ response: 'pinned' })
    expect(outputs.rag).toEqual({ answer: 'aliased' })
    expect(outputs.plain).toEqual({ value: 1 })
    // The node under test itself is never a stand-in.
    expect(outputs.target).toBeUndefined()
  })

  test('oversized stand-ins are dropped', () => {
    const def: WorkflowDefinition = {
      nodes: [
        node('big', 'ai_agent', { [PIN_KEY]: { blob: 'x'.repeat(60_000) } }),
        node('target', 'mapper'),
      ],
      edges: [],
      variables: [],
    }
    expect(collectTestOutputs(def, 'target', {}).big).toBeUndefined()
  })
})

describe('partial-run replays and the resume hash', () => {
  test('the engine replay feeds the pinned sample downstream instead of the carried checkpoint', () => {
    const engine = read('src/services/execution-engine.ts')
    expect(engine).toContain('const pinnedOutput = getPinned(nodeById.get(nodeId) ?? null)')
    expect(engine).toContain('(pinnedOutput as Record<string, unknown> | null) ?? state.output')
  })

  test('a changed pinned sample does not count as a step-behaviour change on resume', () => {
    const resume = read('src/services/execution-resume.ts')
    expect(resume).toContain('pinnedOutput: _pinnedOutput')
  })
})
