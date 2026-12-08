import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  cellText, chunk, emptyRow, gridColumns, newRowKey, parseCell, sortRowsForGrid, splitRows, validateColumnName, withCell,
} from '@/lib/table-grid'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('table grid logic', () => {
  test('columns keep first-seen order, then panel-only columns, and are capped', () => {
    const rows = [{ value: { Name: 'a', Status: 'x' } }, { value: 'plain' }, { value: { Phone: '1', Name: 'b' } }]
    expect(gridColumns(rows, ['Notes', 'Name'])).toEqual(['Name', 'Status', 'Phone', 'Notes'])
    expect(gridColumns([{ value: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, 1])) }], [], 5)).toHaveLength(5)
  })

  test('plain-value rows are kept out of the grid and counted', () => {
    const { tableRows, plainCount } = splitRows([{ value: { A: 1 } }, { value: 5 }, { value: [1] }, { value: null }])
    expect(tableRows).toHaveLength(1)
    expect(plainCount).toBe(3)
  })

  test('rows stay in creation order, so an edit does not move a row', () => {
    const sorted = sortRowsForGrid([
      { key: 'b', created_at: '2026-01-02T00:00:00Z' },
      { key: 'a', created_at: '2026-01-01T00:00:00Z' },
      { key: 'c', created_at: '2026-01-02T00:00:00Z' },
    ])
    expect(sorted.map(r => r.key)).toEqual(['a', 'b', 'c'])
  })

  test('cells show text for any value', () => {
    expect(cellText(null)).toBe('')
    expect(cellText(undefined)).toBe('')
    expect(cellText(12)).toBe('12')
    expect(cellText(false)).toBe('false')
    expect(cellText({ a: 1 })).toBe('{"a":1}')
  })

  test('typed text keeps numbers and true/false as such, otherwise stays text', () => {
    expect(parseCell('42', 7)).toBe(42)
    expect(parseCell('abc', 7)).toBe('abc')
    expect(parseCell('', 7)).toBe('')
    expect(parseCell('true', false)).toBe(true)
    expect(parseCell('007', 'x')).toBe('007')
    expect(parseCell('{"a":2}', { a: 1 })).toEqual({ a: 2 })
    expect(parseCell('{bad', { a: 1 })).toBe('{bad')
  })

  test('changing one cell leaves the other columns alone', () => {
    expect(withCell({ Name: 'Ada', Age: 30 }, 'Age', '31')).toEqual({ Name: 'Ada', Age: 31 })
    expect(withCell(null, 'Name', 'x')).toEqual({ Name: 'x' })
  })

  test('a new row has every column, empty', () => {
    expect(emptyRow(['A', 'B'])).toEqual({ A: '', B: '' })
  })

  test('column names are checked and row keys look like row_...', () => {
    expect(validateColumnName(' Post date ')).toEqual({ ok: true, column: 'Post date' })
    for (const bad of ['', 'x'.repeat(61), 'a;b', '{{x}}', null]) expect(validateColumnName(bad).ok).toBe(false)
    expect(newRowKey(1_700_000_000_000, 0.5)).toMatch(/^row_[a-z0-9]+_[a-z0-9]{4}$/)
    expect(newRowKey()).not.toBe(newRowKey(Date.now() + 1, 0.123))
  })

  test('big writes are split into groups the rows API accepts', () => {
    expect(chunk(Array.from({ length: 250 }, (_, i) => i)).map(g => g.length)).toEqual([100, 100, 50])
    expect(chunk([])).toEqual([])
  })
})

describe('table tab on the canvas', () => {
  const editor = read('src/components/canvas/canvas-editor.tsx')
  const panel = read('src/components/canvas/table-panel.tsx')
  test('the bottom panel has a Table tab that shows the table panel and room to work', () => {
    expect(editor).toContain('data-testid="canvas-table-tab"')
    expect(editor).toContain('<TablePanel />')
    expect(editor).toContain('maxSize={70}')
    expect(editor).toContain('Logs &amp; Table')
  })
  test('cells save when you leave them and a new column is written into every row', () => {
    expect(panel).toContain('onBlur={(e) => void saveCell(row, name, e.target.value)}')
    expect(panel).toContain('sorted.map((row) => ({ key: row.key, value: withCell(row.value, check.column')
    expect(panel).toContain('chunk(items, 100)')
  })
})
