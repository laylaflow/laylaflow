import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateKeyField, DATA_STORE_DEFAULT_KEY_FIELD } from '@/services/data-stores'

describe('data store key field', () => {
  it('blank or "key" means the default identifier', () => {
    expect(validateKeyField(undefined)).toEqual({ ok: true, keyField: null })
    expect(validateKeyField('')).toEqual({ ok: true, keyField: null })
    expect(validateKeyField(null)).toEqual({ ok: true, keyField: null })
    expect(validateKeyField(DATA_STORE_DEFAULT_KEY_FIELD)).toEqual({ ok: true, keyField: null })
  })

  it('accepts business identifier names', () => {
    expect(validateKeyField('email')).toEqual({ ok: true, keyField: 'email' })
    expect(validateKeyField('invoice_id')).toEqual({ ok: true, keyField: 'invoice_id' })
    expect(validateKeyField('order_number2')).toEqual({ ok: true, keyField: 'order_number2' })
  })

  it('rejects names that could break a column path or are too long', () => {
    expect(validateKeyField('Invoice ID').ok).toBe(false)
    expect(validateKeyField('1st_id').ok).toBe(false)
    expect(validateKeyField('a-b').ok).toBe(false)
    expect(validateKeyField('a.b').ok).toBe(false)
    expect(validateKeyField('x'.repeat(65)).ok).toBe(false)
    expect(validateKeyField(42).ok).toBe(false)
  })
})

describe('data store operation names', () => {
  const executor = readFileSync('src/services/data-store-node.ts', 'utf8')
  const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')

  it('exposes the standard names and keeps the original ones working', () => {
    for (const name of ['upsert_row', 'get_by_key', 'search_rows', 'increment_number', 'delete_row', 'get', 'set', 'delete', 'list', 'increment', 'add', 'update', 'find', 'query']) {
      expect(executor).toContain(`'${name}'`)
    }
    expect(executor).toContain("upsert_row: 'set'")
    expect(executor).toContain("search_rows: 'query'")
  })

  it('shows the standard names in the canvas dropdown', () => {
    for (const name of ['get_by_key', 'upsert_row', 'increment_number', 'delete_row', 'search_rows']) {
      expect(panel).toContain(`<SelectItem value="${name}"`)
    }
  })
})
