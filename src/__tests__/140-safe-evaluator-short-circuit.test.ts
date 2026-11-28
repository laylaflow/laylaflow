import { describe, expect, test } from 'bun:test'
import { safeEval } from '@/services/safe-evaluator'

describe('|| and && read their right side even when the left decides the result', () => {
  test('a truthy left side of || does not leave the right side unread', () => {
    expect(safeEval(`1 || 'x'`, {})).toBe(1)
    expect(safeEval(`'a' || 'x'`, {})).toBe('a')
    expect(safeEval(`true || false`, {})).toBe(true)
    expect(safeEval(`[1] || 5`, {})).toEqual([1])
    expect(safeEval(`input.items || []`, { items: [1, 2] })).toEqual([1, 2])
  })

  test('a falsy left side of && does not leave the right side unread', () => {
    expect(safeEval(`0 && 'x'`, {})).toBe(0)
    expect(safeEval(`'' && [1]`, {})).toBe('')
  })

  test('the usual default and guard patterns still work', () => {
    expect(safeEval(`0 || 'x'`, {})).toBe('x')
    expect(safeEval(`1 && 'x'`, {})).toBe('x')
    expect(safeEval(`input.missing || 'fallback'`, {})).toBe('fallback')
    expect(safeEval(`input.a || input.b || 'none'`, { a: '', b: 'b' })).toBe('b')
    expect(safeEval(`input.n > 1 && input.n < 5`, { n: 3 })).toBe(true)
  })
})
