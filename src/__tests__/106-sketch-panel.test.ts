/**
 * Sketch panel — sanity checks on the example prompts.
 *
 * The interesting logic (API call, draft acceptance) is integration-level
 * and already covered by the existing AI generation tests. This test file
 * just locks in the example list shape so a refactor can't silently drop or
 * mangle the prompts users see in the UI.
 */
import { describe, it, expect } from 'bun:test'
import { SKETCH_EXAMPLES } from '@/components/canvas/sketch-panel'

describe('SketchPanel examples', () => {
  it('exposes a non-empty list of prompts', () => {
    expect(Array.isArray(SKETCH_EXAMPLES)).toBe(true)
    expect(SKETCH_EXAMPLES.length).toBeGreaterThan(0)
  })

  it('every example is a non-empty string under 200 characters', () => {
    for (const ex of SKETCH_EXAMPLES) {
      expect(typeof ex).toBe('string')
      expect(ex.length).toBeGreaterThan(10)
      expect(ex.length).toBeLessThan(200)
    }
  })

  it('every example mentions a trigger word so the AI has something to act on', () => {
    const triggers = ['when', 'every', 'on a', 'if']
    for (const ex of SKETCH_EXAMPLES) {
      const lower = ex.toLowerCase()
      expect(triggers.some(t => lower.includes(t))).toBe(true)
    }
  })
})
