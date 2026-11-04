import { describe, expect, it } from 'bun:test'
import { safeEval, SafeEvalError } from '@/services/safe-evaluator'

describe('safe evaluator wall-clock deadline', () => {
  it('aborts a chained backtracking-regex expression instead of blocking the process', () => {
    // 200 items x ~0.8s per catastrophic match would block for minutes without a deadline.
    const items = Array.from({ length: 200 }, () => 'a'.repeat(30) + '!')
    const started = Date.now()
    expect(() => safeEval("input.items.map(x => x.match('(a+)+$')).length", { items })).toThrow(SafeEvalError)
    // Deadline is 2s; allow one in-flight regex call (<~1s) of overrun plus slack.
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('reports the time limit in the error message', () => {
    const items = Array.from({ length: 200 }, () => 'a'.repeat(30) + '!')
    expect(() => safeEval("input.items.map(x => x.match('(a+)+$')).length", { items })).toThrow(/maximum execution time/)
  })

  it('still evaluates normal expressions, including ordinary regex matches', () => {
    expect(safeEval('input.items.map(x => x * 2).length', { items: [1, 2, 3] })).toBe(3)
    expect(safeEval("input.s.match('[0-9]+')[0]", { s: 'order 12345 shipped' })).toBe('12345')
    expect(safeEval("input.s.search('b')", { s: 'abc' })).toBe(1)
  })
})
