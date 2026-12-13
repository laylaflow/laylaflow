import { describe, expect, it } from 'bun:test'
import { variableItems } from '@/lib/insert-data'

describe('variable picker shows secrets by name only', () => {
  it('never shows a secret value and marks it as a secret', () => {
    const items = variableItems([{ key: 'API_TOKEN', value: '', type: 'text', environment: 'all', hasValue: true }])
    expect(items).toHaveLength(1)
    expect(items[0].label).toBe('API_TOKEN (secret)')
    expect(items[0].hint).toBe('SECRET ••••••••')
    expect(items[0].ref).toBe('{{ vars.API_TOKEN }}')
  })
})
