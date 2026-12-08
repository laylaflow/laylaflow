import { describe, expect, test } from 'bun:test'
import {
  coerceVariableValue, environmentForTrigger, resolveVariables, validateTypedValue,
  validateVariableEnvironment, validateVariableType,
} from '@/lib/org-variables'
import { insertableGroups, variableItems } from '@/lib/insert-data'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'

const rows = [
  { key: 'BASE_URL', value: 'https://live.example.com', type: 'url', environment: 'production' },
  { key: 'BASE_URL', value: 'https://sandbox.example.com', type: 'url', environment: 'test' },
  { key: 'TEAM', value: 'support', type: 'text', environment: 'all' },
  { key: 'LIMIT', value: '5', type: 'number', environment: 'all' },
  { key: 'LIMIT', value: '500', type: 'number', environment: 'production' },
  { key: 'DRY_RUN', value: 'true', type: 'boolean', environment: 'all' },
  { key: 'RULES', value: '{"a":[1,2]}', type: 'json', environment: 'all' },
]

describe('variables per environment', () => {
  test('a test run reads test values, a real run production values, both fall back to "all"', () => {
    const test = resolveVariables(rows, 'test')
    const prod = resolveVariables(rows, 'production')
    expect(test.BASE_URL).toBe('https://sandbox.example.com')
    expect(prod.BASE_URL).toBe('https://live.example.com')
    expect(test.TEAM).toBe('support')
    expect(prod.TEAM).toBe('support')
    expect(test.LIMIT).toBe(5)
    expect(prod.LIMIT).toBe(500)
  })
  test('typed values arrive as real numbers, booleans and JSON', () => {
    const vars = resolveVariables(rows, 'test')
    expect(vars.DRY_RUN).toBe(true)
    expect(vars.RULES).toEqual({ a: [1, 2] })
    expect(coerceVariableValue('number', 'abc')).toBe('abc')
    expect(coerceVariableValue('text', '12')).toBe('12')
  })
  test('editor runs are test, everything else is production', () => {
    expect(environmentForTrigger('manual')).toBe('test')
    expect(environmentForTrigger('test')).toBe('test')
    for (const kind of ['webhook', 'schedule', 'form', 'chat', 'api', 'replay', 'sub_workflow', undefined]) expect(environmentForTrigger(kind)).toBe('production')
  })
  test('environment and type are validated, and values must fit their type', () => {
    expect(validateVariableEnvironment(undefined)).toEqual({ ok: true, environment: 'all' })
    expect(validateVariableEnvironment('staging').ok).toBe(false)
    expect(validateVariableType('number')).toEqual({ ok: true, type: 'number' })
    expect(validateVariableType('date').ok).toBe(false)
    expect(validateTypedValue('number', '3.5').ok).toBe(true)
    expect(validateTypedValue('number', 'three').ok).toBe(false)
    expect(validateTypedValue('boolean', 'yes').ok).toBe(false)
    expect(validateTypedValue('url', 'ftp://x').ok).toBe(false)
    expect(validateTypedValue('url', 'https://x.com').ok).toBe(true)
    expect(validateTypedValue('json', '{bad').ok).toBe(false)
    expect(validateTypedValue('number', '').ok).toBe(true)
  })
  test('a step can not overwrite built-in values', () => {
    const merged = mergeWorkflowNodeOutput({ system: { environment: 'test' } }, 'n1', { system: { environment: 'production' } })
    expect(merged.system).toEqual({ environment: 'test' })
  })
})

describe('the Insert data picker lists variables and built-in values', () => {
  const definition = { nodes: [{ id: 'a', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] } as never
  test('one entry per name with each environment value in the hint', () => {
    const items = variableItems(rows)
    const base = items.find(item => item.ref === '{{ vars.BASE_URL }}')
    expect(base?.label).toBe('BASE_URL (Link (URL))')
    expect(base?.hint).toContain('Test: https://sandbox.example.com')
    expect(base?.hint).toContain('Production: https://live.example.com')
    expect(items.filter(item => item.ref === '{{ vars.LIMIT }}')).toHaveLength(1)
  })
  test('variables and built-ins appear even with no earlier step', () => {
    const groups = insertableGroups(definition, 'a', { variables: rows })
    expect(groups.find(group => group.id === '__variables')?.items.length).toBe(5)
    const system = groups.find(group => group.id === '__system')
    expect(system?.items.map(item => item.ref)).toContain('{{ system.today }}')
    expect(system?.items.map(item => item.ref)).toContain('{{ system.environment }}')
  })
  test('invalid names are never offered', () => {
    expect(variableItems([{ key: 'bad name', value: 'x' }, { key: '1x', value: 'y' }])).toEqual([])
  })
})
