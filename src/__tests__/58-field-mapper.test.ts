import { describe, expect, test } from 'bun:test'
import { applyFieldMapping, readMappedValue } from '../lib/field-mapper'

describe('field mapper', () => {
  const input = { customer: { email: 'alex@example.com', name: 'Alex' }, items: [{ sku: 'SKU-1' }], 'legacy.key': 'legacy-value' }

  test('reads nested object and array paths while preserving dotted legacy keys', () => {
    expect(readMappedValue(input, 'customer.email')).toBe('alex@example.com')
    expect(readMappedValue(input, 'items[0].sku')).toBe('SKU-1')
    expect(readMappedValue(input, 'legacy.key')).toBe('legacy-value')
  })

  test('creates nested destination objects and supports literal values', () => {
    expect(applyFieldMapping(input, {
      'contact.email': 'customer.email',
      'firstItem.sku': 'items[0].sku',
      active: true,
      retries: 0,
    })).toEqual({
      contact: { email: 'alex@example.com' },
      firstItem: { sku: 'SKU-1' },
      active: true,
      retries: 0,
    })
  })

  test('returns undefined for missing paths without throwing', () => {
    expect(applyFieldMapping(input, { missing: 'customer.phone' })).toEqual({ missing: undefined })
  })

  test('rejects prototype-polluting source and destination paths', () => {
    expect(() => applyFieldMapping(input, { '__proto__.polluted': 'customer.email' })).toThrow('Unsafe or empty field path')
    expect(() => applyFieldMapping(input, { safe: 'constructor.prototype' })).toThrow('Unsafe or empty field path')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  test('rejects conflicting nested destination paths', () => {
    expect(() => applyFieldMapping(input, { contact: 'customer', 'contact.email': 'customer.email' })).toThrow('Duplicate mapping target')
  })
})
