import { describe, expect, it } from 'bun:test'
import { parseCellDraft } from '@/components/data-stores/data-stores-page'

describe('Data Store grid cells parse what is typed by column type', () => {
  it('number accepts whole and decimal numbers and rejects text', () => {
    expect(parseCellDraft('number', ' 42 ')).toEqual({ ok: true, value: 42 })
    expect(parseCellDraft('number', '-1.5')).toEqual({ ok: true, value: -1.5 })
    expect(parseCellDraft('number', 'forty').ok).toBe(false)
  })

  it('boolean accepts true, yes, false and no in any case', () => {
    expect(parseCellDraft('boolean', 'Yes')).toEqual({ ok: true, value: true })
    expect(parseCellDraft('boolean', 'no')).toEqual({ ok: true, value: false })
    expect(parseCellDraft('boolean', 'maybe').ok).toBe(false)
  })

  it('date accepts a parseable date and keeps the typed text for the server to convert', () => {
    expect(parseCellDraft('date', '2026-12-31')).toEqual({ ok: true, value: '2026-12-31' })
    expect(parseCellDraft('date', 'not a date').ok).toBe(false)
  })

  it('json must be valid JSON and an empty json cell is refused', () => {
    expect(parseCellDraft('json', '{"a": [1, 2]}')).toEqual({ ok: true, value: { a: [1, 2] } })
    expect(parseCellDraft('json', '{a: 1}').ok).toBe(false)
    expect(parseCellDraft('json', '  ').ok).toBe(false)
  })

  it('an empty typed cell is stored as null so the column is cleared', () => {
    expect(parseCellDraft('text', '')).toEqual({ ok: true, value: null })
    expect(parseCellDraft('number', '  ')).toEqual({ ok: true, value: null })
  })

  it('text keeps exactly what was typed', () => {
    expect(parseCellDraft('text', ' Ada ')).toEqual({ ok: true, value: ' Ada ' })
  })
})
