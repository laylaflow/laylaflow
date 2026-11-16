import { describe, expect, test } from 'bun:test'
import { safeEval, SafeEvalError } from '@/services/safe-evaluator'

describe('?? uses the right side only for null or undefined', () => {
  test('keeps 0, empty string and false (unlike ||)', () => {
    expect(safeEval(`0 ?? 5`, {})).toBe(0)
    expect(safeEval(`'' ?? 'x'`, {})).toBe('')
    expect(safeEval(`false ?? true`, {})).toBe(false)
    expect(safeEval(`input.n ?? 9`, { n: 0 })).toBe(0)
    expect(safeEval(`input.n || 9`, { n: 0 })).toBe(9)
  })
  test('falls back for null, undefined and missing fields', () => {
    expect(safeEval(`null ?? 'x'`, {})).toBe('x')
    expect(safeEval(`undefined ?? 'x'`, {})).toBe('x')
    expect(safeEval(`input.missing ?? 'fallback'`, {})).toBe('fallback')
  })
  test('chains, and the right side is always read so no tokens are left over', () => {
    expect(safeEval(`input.a ?? input.b ?? 'none'`, { b: 'b' })).toBe('b')
    expect(safeEval(`1 ?? 'x'`, {})).toBe(1)
    expect(safeEval(`[1] ?? [2, 3]`, {})).toEqual([1])
  })
  test('works with ternary and arithmetic, and a lone ? is still a ternary', () => {
    expect(safeEval(`(input.n ?? 1) + 1`, { n: 4 })).toBe(5)
    expect(safeEval(`input.n ?? 1 ? 'yes' : 'no'`, { n: 0 })).toBe('no')
    expect(safeEval(`input.ok ? 1 : 2`, { ok: true })).toBe(1)
  })
  test('a stray ? is still an error', () => {
    expect(() => safeEval(`1 ? 2`, {})).toThrow(SafeEvalError)
  })
})

describe("computed ['prop'] access obeys the same property allowlist as dot access", () => {
  test('normal computed reads still work, matching dot access', () => {
    expect(safeEval(`input['name']`, { name: 'flowpilot' })).toBe('flowpilot')
    expect(safeEval(`$['name']`, { name: 'flowpilot' })).toBe('flowpilot')
    expect(safeEval(`input.items[1]`, { items: ['a', 'b'] })).toBe('b')
    expect(safeEval(`input['items']['length']`, { items: ['a', 'b'] })).toBe(2)
  })

  test('__proto__ is refused, including unicode-escaped spellings', () => {
    expect(() => safeEval(`input['__proto__']`, {})).toThrow(SafeEvalError)
    // The tokenizer decodes \uXXXX escapes, so this spelled-out form must be
    // rejected too — it used to return Object.prototype.
    expect(() => safeEval(`input['\\u005f\\u005fproto__']`, {})).toThrow(SafeEvalError)
    // Fully escaped spelling: decodes to exactly "__proto__".
    expect(() => safeEval(`input['\\u005f\\u005fproto\\u005f\\u005f']`, {})).toThrow(SafeEvalError)
  })

  test('constructor and prototype are refused', () => {
    expect(() => safeEval(`input['constructor']`, {})).toThrow(SafeEvalError)
    expect(() => safeEval(`input['prototype']`, {})).toThrow(SafeEvalError)
    expect(() => safeEval(`input['\\u0063onstructor']`, {})).toThrow(SafeEvalError)
  })
})
