/**
 * Workflow Parameters — pure logic tests.
 *
 * Confirms the parameter lifecycle: declare → get → validate → build
 * input. Also confirms the wrapper/unwrapper are pure and don't
 * mutate the original.
 */

import { describe, it, expect } from 'bun:test'
import {
  isParameter,
  getParameterDefault,
  makeParameter,
  unmakeParameter,
  getParameters,
  getInternalVariables,
  buildParameterInput,
  validateParameterInput,
  describeParameters,
} from '@/lib/workflow-parameters'
import type { WorkflowDefinition, WorkflowVariable } from '@/lib/types'

function var_(id: string, name: string, type: WorkflowVariable['type'], defaultValue: unknown): WorkflowVariable {
  return { id, name, type, defaultValue }
}

function def(variables: WorkflowVariable[]): WorkflowDefinition {
  return { nodes: [], edges: [], variables }
}

describe('isParameter', () => {
  it('returns false for a regular variable', () => {
    const v = var_('v1', 'count', 'number', 0)
    expect(isParameter(v)).toBe(false)
  })

  it('returns true for a parameter (wrapped with __isParameter)', () => {
    const v = var_('v1', 'recipient', 'string', { __isParameter: true, default: '' })
    expect(isParameter(v)).toBe(true)
  })

  it('returns false for undefined defaultValue', () => {
    const v = var_('v1', 'x', 'string', undefined)
    expect(isParameter(v)).toBe(false)
  })

  it('returns false for array defaultValue (not a wrapper)', () => {
    const v = var_('v1', 'items', 'array', [1, 2, 3])
    expect(isParameter(v)).toBe(false)
  })
})

describe('getParameterDefault', () => {
  it('returns the default value from the wrapper', () => {
    const v = var_('v1', 'name', 'string', { __isParameter: true, default: 'World' })
    expect(getParameterDefault(v)).toBe('World')
  })

  it('returns the raw defaultValue for non-parameters', () => {
    const v = var_('v1', 'count', 'number', 42)
    expect(getParameterDefault(v)).toBe(42)
  })

  it('returns null when default is not set in the wrapper', () => {
    const v = var_('v1', 'name', 'string', { __isParameter: true })
    expect(getParameterDefault(v)).toBeNull()
  })
})

describe('makeParameter', () => {
  it('wraps a regular variable as a parameter', () => {
    const v = var_('v1', 'name', 'string', 'default')
    const param = makeParameter(v)
    expect(isParameter(param)).toBe(true)
    expect(getParameterDefault(param)).toBe('default')
  })

  it('preserves the id, name, and type', () => {
    const v = var_('v1', 'count', 'number', 0)
    const param = makeParameter(v)
    expect(param.id).toBe('v1')
    expect(param.name).toBe('count')
    expect(param.type).toBe('number')
  })

  it('does not mutate the original variable', () => {
    const v = var_('v1', 'name', 'string', 'default')
    makeParameter(v)
    expect(isParameter(v)).toBe(false)
  })
})

describe('unmakeParameter', () => {
  it('unwraps a parameter back to a regular variable', () => {
    const v = var_('v1', 'name', 'string', { __isParameter: true, default: 'hello' })
    const regular = unmakeParameter(v)
    expect(isParameter(regular)).toBe(false)
    expect(regular.defaultValue).toBe('hello')
  })

  it('does not mutate the original parameter', () => {
    const v = var_('v1', 'name', 'string', { __isParameter: true, default: 'hello' })
    unmakeParameter(v)
    expect(isParameter(v)).toBe(true)
  })

  it('passes through non-parameters unchanged', () => {
    const v = var_('v1', 'count', 'number', 42)
    const result = unmakeParameter(v)
    expect(result.defaultValue).toBe(42)
  })
})

describe('getParameters', () => {
  it('returns only parameter variables from a definition', () => {
    const d = def([
      var_('v1', 'internal', 'string', 'value'),
      var_('v2', 'recipient', 'string', { __isParameter: true, default: '' }),
      var_('v3', 'count', 'number', { __isParameter: true, default: 1 }),
    ])
    const params = getParameters(d)
    expect(params).toHaveLength(2)
    expect(params[0].name).toBe('recipient')
    expect(params[1].name).toBe('count')
  })

  it('returns empty when no parameters', () => {
    const d = def([var_('v1', 'internal', 'string', 'value')])
    expect(getParameters(d)).toEqual([])
  })

  it('returns empty for empty variables', () => {
    const d = def([])
    expect(getParameters(d)).toEqual([])
  })
})

describe('getInternalVariables', () => {
  it('returns only non-parameter variables', () => {
    const d = def([
      var_('v1', 'internal', 'string', 'value'),
      var_('v2', 'recipient', 'string', { __isParameter: true, default: '' }),
    ])
    const internals = getInternalVariables(d)
    expect(internals).toHaveLength(1)
    expect(internals[0].name).toBe('internal')
  })
})

describe('buildParameterInput', () => {
  it('merges caller values with defaults', () => {
    const d = def([
      var_('v1', 'name', 'string', { __isParameter: true, default: 'World' }),
      var_('v2', 'count', 'number', { __isParameter: true, default: 1 }),
    ])
    const input = buildParameterInput(d, { name: 'Alice' })
    expect(input.name).toBe('Alice')
    expect(input.count).toBe(1) // default used
  })

  it('returns empty when no parameters', () => {
    const d = def([])
    const input = buildParameterInput(d, { foo: 'bar' })
    expect(input).toEqual({})
  })

  it('uses defaults for all parameters when no caller values', () => {
    const d = def([
      var_('v1', 'name', 'string', { __isParameter: true, default: 'default' }),
    ])
    const input = buildParameterInput(d, {})
    expect(input.name).toBe('default')
  })
})

describe('validateParameterInput', () => {
  it('returns no errors for correct types', () => {
    const d = def([
      var_('v1', 'name', 'string', { __isParameter: true, default: '' }),
      var_('v2', 'count', 'number', { __isParameter: true, default: 0 }),
    ])
    const errors = validateParameterInput(d, { name: 'Alice', count: 42 })
    expect(errors).toHaveLength(0)
  })

  it('returns an error for wrong string type', () => {
    const d = def([var_('v1', 'name', 'string', { __isParameter: true, default: '' })])
    const errors = validateParameterInput(d, { name: 123 })
    expect(errors.length).toBeGreaterThan(0)
    expect(errors[0]).toContain('string')
  })

  it('returns an error for wrong number type', () => {
    const d = def([var_('v1', 'count', 'number', { __isParameter: true, default: 0 })])
    const errors = validateParameterInput(d, { count: 'abc' })
    expect(errors.length).toBeGreaterThan(0)
    expect(errors[0]).toContain('number')
  })

  it('returns an error for wrong array type', () => {
    const d = def([var_('v1', 'items', 'array', { __isParameter: true, default: [] })])
    const errors = validateParameterInput(d, { items: 'not-an-array' })
    expect(errors.length).toBeGreaterThan(0)
    expect(errors[0]).toContain('array')
  })

  it('returns no errors for missing values (defaults used)', () => {
    const d = def([var_('v1', 'name', 'string', { __isParameter: true, default: '' })])
    const errors = validateParameterInput(d, {})
    expect(errors).toHaveLength(0)
  })

  it('returns no errors for object type with object value', () => {
    const d = def([var_('v1', 'config', 'object', { __isParameter: true, default: {} })])
    const errors = validateParameterInput(d, { config: { key: 'value' } })
    expect(errors).toHaveLength(0)
  })
})

describe('describeParameters', () => {
  it('returns a human-readable parameter list', () => {
    const d = def([
      var_('v1', 'name', 'string', { __isParameter: true, default: 'World' }),
      var_('v2', 'count', 'number', { __isParameter: true, default: 1 }),
    ])
    const desc = describeParameters(d)
    expect(desc).toHaveLength(2)
    expect(desc[0].name).toBe('name')
    expect(desc[0].type).toBe('string')
    expect(desc[0].defaultValue).toBe('World')
    expect(desc[1].name).toBe('count')
    expect(desc[1].type).toBe('number')
    expect(desc[1].defaultValue).toBe(1)
  })

  it('marks a parameter with null default as required', () => {
    const d = def([var_('v1', 'name', 'string', { __isParameter: true })])
    const desc = describeParameters(d)
    expect(desc[0].required).toBe(true)
  })

  it('marks a parameter with a default as not required', () => {
    const d = def([var_('v1', 'name', 'string', { __isParameter: true, default: 'hello' })])
    const desc = describeParameters(d)
    expect(desc[0].required).toBe(false)
  })
})
