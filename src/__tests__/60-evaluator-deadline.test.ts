import { describe, expect, it } from 'bun:test'
import { safeEval, SafeEvalError } from '@/services/safe-evaluator'

describe('safe evaluator wall-clock deadline', () => {
  it('aborts a chained backtracking-regex expression instead of blocking the process', () => {
    // AUDIT fix (H-2): catastrophic patterns like (a+)+$ are now rejected by
    // the pre-call regex guard before V8 ever compiles them — the expression
    // fails fast instead of burning one native regex call per item. The
    // wall-clock deadline remains the backstop for interpreter-level work.
    const items = Array.from({ length: 200 }, () => 'a'.repeat(30) + '!')
    const started = Date.now()
    expect(() => safeEval("input.items.map(x => x.match('(a+)+$')).length", { items })).toThrow(SafeEvalError)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('reports the ambiguous-quantified-group guard for catastrophic patterns', () => {
    const items = Array.from({ length: 200 }, () => 'a'.repeat(30) + '!')
    expect(() => safeEval("input.items.map(x => x.match('(a+)+$')).length", { items })).toThrow(/too ambiguous/)
  })

  it('still evaluates normal expressions, including ordinary regex matches', () => {
    expect(safeEval('input.items.map(x => x * 2).length', { items: [1, 2, 3] })).toBe(3)
    expect(safeEval("input.s.match('[0-9]+')[0]", { s: 'order 12345 shipped' })).toBe('12345')
    expect(safeEval("input.s.search('b')", { s: 'abc' })).toBe(1)
  })
})
