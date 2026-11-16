/**
 * Data pinning — pure logic tests.
 *
 * Confirms the pin/unpin cycle works, data is stored in the node's
 * data field, the size limit is enforced, and the summarize function
 * correctly identifies pinned nodes.
 */

import { describe, it, expect } from 'bun:test'
import {
  hasPinnedOutput,
  getPinnedOutput,
  pinNodeOutput,
  unpinNodeOutput,
  shouldUsePinnedData,
  summarizePins,
  formatPinnedAt,
  PINNED_OUTPUT_KEY,
  PINNED_AT_KEY,
  MAX_PINNED_DATA_BYTES,
} from '@/lib/data-pinning'

describe('hasPinnedOutput', () => {
  it('returns false for a node with no pinned data', () => {
    expect(hasPinnedOutput({})).toBe(false)
    expect(hasPinnedOutput({ label: 'test' })).toBe(false)
  })

  it('returns true when __pinnedOutput is set', () => {
    expect(hasPinnedOutput({ [PINNED_OUTPUT_KEY]: { data: 'test' } })).toBe(true)
  })

  it('returns false when __pinnedOutput is null or undefined', () => {
    expect(hasPinnedOutput({ [PINNED_OUTPUT_KEY]: null })).toBe(false)
    expect(hasPinnedOutput({ [PINNED_OUTPUT_KEY]: undefined })).toBe(false)
  })
})

describe('getPinnedOutput', () => {
  it('returns the pinned output data', () => {
    const data = { [PINNED_OUTPUT_KEY]: { result: 'hello' } }
    expect(getPinnedOutput(data)).toEqual({ result: 'hello' })
  })

  it('returns null when no pinned data', () => {
    expect(getPinnedOutput({})).toBeNull()
  })
})

describe('pinNodeOutput', () => {
  it('adds __pinnedOutput and __pinnedAt to the node data', () => {
    const original = { label: 'Test', url: 'https://example.com' }
    const output = { status: 200, data: 'hello' }
    const result = pinNodeOutput(original, output)
    expect(result.data[PINNED_OUTPUT_KEY]).toEqual(output)
    expect(typeof result.data[PINNED_AT_KEY]).toBe('string')
    // Original fields are preserved.
    expect(result.data.label).toBe('Test')
    expect(result.data.url).toBe('https://example.com')
  })

  it('does not mutate the original data', () => {
    const original: Record<string, unknown> = { label: 'Test' }
    const result = pinNodeOutput(original, { data: 'pinned' })
    expect(original[PINNED_OUTPUT_KEY as string]).toBeUndefined()
    expect(result.data[PINNED_OUTPUT_KEY]).toEqual({ data: 'pinned' })
  })

  it('rejects data exceeding the 100 KB limit', () => {
    const large = { data: 'x'.repeat(MAX_PINNED_DATA_BYTES + 100) }
    const result = pinNodeOutput({}, large)
    expect(result.error).toBeDefined()
    expect(result.error).toContain('100 KB')
    // The data should be unchanged on error.
    expect(result.data[PINNED_OUTPUT_KEY]).toBeUndefined()
  })

  it('accepts data just under the limit', () => {
    const almost = { data: 'x'.repeat(MAX_PINNED_DATA_BYTES - 100) }
    const result = pinNodeOutput({}, almost)
    expect(result.error).toBeUndefined()
    expect(result.data[PINNED_OUTPUT_KEY]).toEqual(almost)
  })
})

describe('unpinNodeOutput', () => {
  it('removes __pinnedOutput and __pinnedAt', () => {
    const data = {
      label: 'Test',
      [PINNED_OUTPUT_KEY]: { data: 'pinned' },
      [PINNED_AT_KEY]: '2026-01-01T00:00:00Z',
    }
    const result = unpinNodeOutput(data)
    expect(result[PINNED_OUTPUT_KEY]).toBeUndefined()
    expect(result[PINNED_AT_KEY]).toBeUndefined()
    // Other fields are preserved.
    expect(result.label).toBe('Test')
  })

  it('does not mutate the original data', () => {
    const data = { label: 'Test', [PINNED_OUTPUT_KEY]: { data: 'pinned' } }
    unpinNodeOutput(data)
    expect(data[PINNED_OUTPUT_KEY]).toEqual({ data: 'pinned' })
  })

  it('works on data that was never pinned', () => {
    const result = unpinNodeOutput({ label: 'Test' })
    expect(result.label).toBe('Test')
    expect(result[PINNED_OUTPUT_KEY]).toBeUndefined()
  })
})

describe('shouldUsePinnedData', () => {
  it('returns the pinned output when available', () => {
    const data = { [PINNED_OUTPUT_KEY]: { result: 'test' } }
    expect(shouldUsePinnedData(data)).toEqual({ result: 'test' })
  })

  it('returns null when no pinned data', () => {
    expect(shouldUsePinnedData({})).toBeNull()
  })
})

describe('summarizePins', () => {
  it('returns empty when no nodes are pinned', () => {
    const def = {
      nodes: [
        { id: 'a', data: { label: 'A' } },
        { id: 'b', data: { label: 'B' } },
      ],
    }
    const result = summarizePins(def)
    expect(result.pinnedNodeIds).toEqual([])
    expect(result.totalPinned).toBe(0)
  })

  it('returns pinned node ids when some are pinned', () => {
    const def = {
      nodes: [
        { id: 'a', data: { label: 'A' } },
        { id: 'b', data: { label: 'B', [PINNED_OUTPUT_KEY]: { data: 'pinned' } } },
        { id: 'c', data: { label: 'C', [PINNED_OUTPUT_KEY]: { data: 'also' } } },
      ],
    }
    const result = summarizePins(def)
    expect(result.pinnedNodeIds).toEqual(['b', 'c'])
    expect(result.totalPinned).toBe(2)
  })
})

describe('formatPinnedAt', () => {
  it('returns empty string when __pinnedAt is missing', () => {
    expect(formatPinnedAt({})).toBe('')
    expect(formatPinnedAt({ [PINNED_AT_KEY]: 123 })).toBe('')
  })

  it('returns a formatted date string when __pinnedAt is present', () => {
    const result = formatPinnedAt({ [PINNED_AT_KEY]: '2026-01-01T12:00:00Z' })
    expect(result.length).toBeGreaterThan(0)
    // Should contain a year.
    expect(result).toContain('2026')
  })
})

describe('Pin → Unpin → Pin cycle', () => {
  it('can pin, unpin, and re-pin without data loss', () => {
    let data: Record<string, unknown> = { label: 'Test' }

    // Pin
    const pinResult = pinNodeOutput(data, { output: 'first' })
    data = pinResult.data
    expect(hasPinnedOutput(data)).toBe(true)

    // Unpin
    data = unpinNodeOutput(data)
    expect(hasPinnedOutput(data)).toBe(false)

    // Re-pin with different data
    const rePinResult = pinNodeOutput(data, { output: 'second' })
    data = rePinResult.data
    expect(hasPinnedOutput(data)).toBe(true)
    expect(getPinnedOutput(data)).toEqual({ output: 'second' })
  })
})
