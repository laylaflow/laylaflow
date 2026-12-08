import { describe, expect, test } from 'bun:test'
import { safeEval } from '@/services/safe-evaluator'

const input = { title: 'Payment OUTAGE hits fintechs', body: 'Transfers fail for hours' }
describe('formula keyword helpers', () => {
  test('containsAny is case-insensitive and takes a comma list', () => {
    expect(safeEval('containsAny(input.title, "outage, breach, down")', input)).toBe(true)
    expect(safeEval('containsAny(input.title, "refund,chargeback")', input)).toBe(false)
  })
  test('containsAny takes an array', () => {
    expect(safeEval('containsAny(input.body, ["fail", "error"])', input)).toBe(true)
  })
  test('containsAll needs every keyword', () => {
    expect(safeEval('containsAll(input.title, "payment, outage")', input)).toBe(true)
    expect(safeEval('containsAll(input.title, "payment, refund")', input)).toBe(false)
    expect(safeEval('containsAll(input.title, "")', input)).toBe(false)
  })
  test('countMatches counts the keywords found', () => {
    expect(safeEval('countMatches(input.title + " " + input.body, "outage,fail,refund")', input)).toBe(2)
  })
  test('missing text is treated as empty', () => {
    expect(safeEval('containsAny(input.nothing, "x")', input)).toBe(false)
  })
  test('works inside a score expression', () => {
    expect(safeEval('containsAny(input.title, "outage") ? 80 : 20', input)).toBe(80)
  })
})
