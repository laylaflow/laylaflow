import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { columnsFromRows, columnTemplate } from '@/lib/data-store-columns'

const panel = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/property-panel.tsx'), 'utf8')

describe('data store columns', () => {
  test('reads column names from table rows, in first-seen order, skipping plain values', () => {
    const rows = [{ value: { Name: 'Ada', Status: 'New' } }, { value: 'plain' }, { value: [1] }, { value: { Status: 'x', Phone: '1' } }, { value: null }]
    expect(columnsFromRows(rows)).toEqual(['Name', 'Status', 'Phone'])
  })

  test('caps the number of columns', () => {
    const wide = { value: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, i])) }
    expect(columnsFromRows([wide], 10)).toHaveLength(10)
  })

  test('builds an empty-cell template for the chosen columns', () => {
    expect(JSON.parse(columnTemplate(['Name', 'Status']))).toEqual({ Name: '', Status: '' })
    expect(JSON.parse(columnTemplate([]))).toEqual({})
  })

  test('the canvas offers find, query, add and update and a column picker', () => {
    for (const op of ['find', 'search_rows', 'add', 'update']) expect(panel).toContain(`<SelectItem value="${op}">`)
    expect(panel).toContain('data-testid="data-store-column"')
    expect(panel).toContain('data-testid="data-store-fill-columns"')
    expect(panel).toContain("!['list','add','find','query','search_rows'].includes(operation)")
  })
})
