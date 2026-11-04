import { describe, expect, it } from 'bun:test'
import { safeEval, SafeEvalError } from '@/services/safe-evaluator'
import { isTokenExpiringSoon } from '@/services/credential-vault'

describe('final production hardening', () => {
  it('evaluates bounded array callbacks correctly', () => {
    expect(safeEval('input.items.map(x => x.value)', { items: [{ value: 1 }, { value: 2 }] })).toEqual([1, 2])
  })

  it('rejects excessive nested callback work', () => {
    const items = Array.from({ length: 1000 }, () => ({ value: 1 }))
    expect(() => safeEval('input.items.map(x => input.items.map(y => y.value))', { items })).toThrow(SafeEvalError)
  })

  it('treats malformed OAuth expiration values as expiring', () => {
    expect(isTokenExpiringSoon('not-a-date', 300)).toBe(true)
    expect(isTokenExpiringSoon(null, 300)).toBe(true)
  })

  it('does not treat a clearly future expiration as expiring', () => {
    expect(isTokenExpiringSoon(Date.now() + 60 * 60 * 1000, 300)).toBe(false)
  })
})
