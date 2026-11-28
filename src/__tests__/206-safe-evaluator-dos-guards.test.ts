/**
 * Pre-call DoS guards in the safe evaluator.
 *
 * AUDIT fix (H-2 + M-1): String.match()/search() compile their string
 * argument as a RegExp and V8's backtracking engine can burn unbounded time
 * in a single native call (the wall-clock deadline cannot interrupt it), and
 * repeat()/padStart()/padEnd()/concat()/split("") allocate their full result
 * before the post-call size checks run. Both surfaces are now validated
 * BEFORE the native call. These tests pin the guard contract: catastrophic
 * patterns and oversized allocations are rejected up front, common benign
 * patterns keep working, and error messages name the offending method.
 */

import { describe, it, expect } from 'bun:test'
import { safeEval, SafeEvalError } from '@/services/safe-evaluator'

function expectRejected(expression: string, input: Record<string, unknown> = {}): SafeEvalError {
  let caught: unknown
  try {
    safeEval(expression, input)
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(SafeEvalError)
  return caught as SafeEvalError
}

describe('safe-evaluator regex pattern guards (match/search)', () => {
  it('allows common benign patterns', () => {
    expect(safeEval('"hello world".match("world") !== null', {})).toBe(true)
    expect(safeEval('"abc123".match("[0-9]+") !== null', {})).toBe(true)
    expect(safeEval('"order_2026".search("order")', {})).toBe(0)
    expect(safeEval('"a-b-c".split("-").length', {})).toBe(3)
    expect(safeEval('"v2".replace("v", "r")', {})).toBe('r2')
  })

  it('allows non-capturing groups with simple quantifiers', () => {
    expect(safeEval('"ababx".match("(?:ab)+x") !== null', {})).toBe(true)
    expect(safeEval('"col_42".match("col_[0-9]{2,4}") !== null', {})).toBe(true)
  })

  it('rejects the exponential alternation family ((a|aa)+)', () => {
    const err = expectRejected('"a".repeat(40).match("(a|aa)+$")')
    expect(err.message).toContain('ambiguous')
  })

  it('rejects nested quantified groups ((a+)+)', () => {
    const err = expectRejected('"aaaaaaaa".match("(a+)+")')
    expect(err.message).toContain('ambiguous')
  })

  it('rejects quantified groups containing quantifiers ((a*b)+)', () => {
    const err = expectRejected('"ababab".match("(a*b)+")')
    expect(err.message).toContain('ambiguous')
  })

  it('rejects quantified groups containing nested groups', () => {
    const err = expectRejected('"ababab".match("(a(b))+")')
    expect(err.message).toContain('ambiguous')
  })

  it('rejects backreferences', () => {
    // \\\\1 in the expression text is needed because the evaluator's tokenizer
    // de-escapes string literals: \\\\1 arrives at match() as the two
    // characters backslash + '1'.
    const err = expectRejected('"aa".match("(a)\\\\1")')
    expect(err.message).toContain('backreferences')
  })

  it('rejects lookaheads', () => {
    const err = expectRejected('"abc".match("(?=.*b)a")')
    expect(err.message).toContain('lookarounds')
  })

  it('rejects adjacent quantified units (a*a*)', () => {
    const err = expectRejected('"aaaaaaaaab".match("a*a*b")')
    expect(err.message).toContain('adjacent quantified units')
  })

  it('rejects adjacent quantified units (\u005c\u0064*\u005c\u0064*)', () => {
    const err = expectRejected('"123456789".match("\\d*\\d*")')
    expect(err.message).toContain('adjacent quantified units')
  })

  it('rejects over-length patterns', () => {
    const err = expectRejected('"abc".match("' + 'a'.repeat(257) + '")')
    expect(err.message).toContain('maximum length')
  })

  it('rejects over-length subjects before compilation', () => {
    const err = expectRejected('"a".repeat(1001).match("a")')
    expect(err.message).toContain('maximum length for match()')
  })

  it('accepts subjects at the cap', () => {
    expect(safeEval('"a".repeat(1000).match("^a+$") !== null', {})).toBe(true)
  })

  it('guards search() the same way', () => {
    const err = expectRejected('"aaaaaaaa".search("(a+)+")')
    expect(err.message).toContain('ambiguous')
  })
})

describe('safe-evaluator pre-call size guards (allocation before native call)', () => {
  it('rejects repeat() that would exceed the string cap before allocating', () => {
    const err = expectRejected('"a".repeat(2000000)')
    expect(err.message).toContain('repeat()')
  })

  it('rejects non-integer and negative repeat counts', () => {
    expect(expectRejected('"a".repeat(1.5)').message).toContain('repeat()')
    expect(expectRejected('"a".repeat(-1)').message).toContain('repeat()')
  })

  it('allows repeat() within the cap', () => {
    expect(safeEval('"a".repeat(100000).length', {})).toBe(100000)
  })

  it('rejects padStart()/padEnd() beyond the cap', () => {
    expect(expectRejected('"a".padStart(2000000, "x")').message).toContain('padStart()')
    expect(expectRejected('"a".padEnd(2000000, "x")').message).toContain('padEnd()')
  })

  it('allows padStart()/padEnd() within the cap', () => {
    expect(safeEval('"a".padStart(500000, "x").length', {})).toBe(500000)
    expect(safeEval('"a".padEnd(500000, "x").length', {})).toBe(500000)
  })

  it('rejects concat() chains that would exceed the cap', () => {
    const err = expectRejected('"a".repeat(600000).concat("b".repeat(600000))')
    expect(err.message).toContain('concat()')
  })

  it('rejects split("") that would exceed the array cap', () => {
    const err = expectRejected('"a".repeat(50001).split("").length')
    expect(err.message).toContain('split("")')
  })

  it('allows split("") within the array cap', () => {
    expect(safeEval('"a".repeat(100).split("").length', {})).toBe(100)
  })
})
