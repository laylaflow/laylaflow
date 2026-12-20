import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeExecutionTriggerData } from '@/services/execution-queue-routing'
import {
  MAX_VARIABLE_OVERRIDES,
  VARIABLE_OVERRIDES_MARKER,
  resolveRunWorkflowVariables,
  validateVariableOverrides,
} from '@/lib/workflow-variable-overrides'

const variables = [
  { id: 'v1', name: 'invoice_prefix', type: 'string', defaultValue: 'INV-' },
  { id: 'v2', name: 'tax_rate', type: 'number', defaultValue: 0.075 },
  { id: 'v3', name: 'send_receipt', type: 'boolean', defaultValue: true },
  { id: 'v4', name: 'line_items', type: 'array', defaultValue: [] },
  { id: 'v5', name: 'customer', type: 'object', defaultValue: { tier: 'standard' } },
]

const readSource = (path: string) => readFileSync(join(import.meta.dir, '..', '..', path), 'utf8')

describe('validateVariableOverrides', () => {
  it('accepts declared variables with values of their declared type', () => {
    const result = validateVariableOverrides(variables, { invoice_prefix: 'RUSH-', tax_rate: 0, send_receipt: false, line_items: [{ sku: 'a' }], customer: { tier: 'gold' } })
    expect(result).toEqual({ ok: true, values: { invoice_prefix: 'RUSH-', tax_rate: 0, send_receipt: false, line_items: [{ sku: 'a' }], customer: { tier: 'gold' } } })
  })

  it('refuses names the workflow does not declare, so a run cannot invent variables', () => {
    const result = validateVariableOverrides(variables, { not_declared: 'x' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('not_declared')
  })

  it('refuses values of the wrong type, numbers that are not finite, and null', () => {
    expect(validateVariableOverrides(variables, { tax_rate: '0.1' }).ok).toBe(false)
    expect(validateVariableOverrides(variables, { tax_rate: Number.NaN }).ok).toBe(false)
    expect(validateVariableOverrides(variables, { send_receipt: 'yes' }).ok).toBe(false)
    expect(validateVariableOverrides(variables, { customer: [] }).ok).toBe(false)
    expect(validateVariableOverrides(variables, { invoice_prefix: null }).ok).toBe(false)
  })

  it('refuses prototype keys, bad identifiers, non-objects and too many entries', () => {
    expect(validateVariableOverrides(variables, JSON.parse('{"__proto__": "x"}')).ok).toBe(false)
    expect(validateVariableOverrides(variables, { 'bad name': 'x' }).ok).toBe(false)
    expect(validateVariableOverrides(variables, ['invoice_prefix']).ok).toBe(false)
    const many = Object.fromEntries(Array.from({ length: MAX_VARIABLE_OVERRIDES + 1 }, (_, i) => [`v${i}`, 1]))
    expect(validateVariableOverrides(variables, many).ok).toBe(false)
  })
})

describe('resolveRunWorkflowVariables', () => {
  it('an override wins for its run, and the other variables keep their defaults', () => {
    const triggerData = { [VARIABLE_OVERRIDES_MARKER]: { invoice_prefix: 'RUSH-' } }
    const { workflow } = resolveRunWorkflowVariables(variables, triggerData)
    expect(workflow).toEqual({ invoice_prefix: 'RUSH-', tax_rate: 0.075, send_receipt: true, line_items: [], customer: { tier: 'standard' } })
  })

  it('a run with no overrides uses the saved defaults', () => {
    const { workflow } = resolveRunWorkflowVariables(variables, { orderId: 42 })
    expect(workflow.invoice_prefix).toBe('INV-')
    expect(workflow.tax_rate).toBe(0.075)
  })

  it('leaves the saved defaults in the definition untouched', () => {
    const before = JSON.stringify(variables)
    resolveRunWorkflowVariables(variables, { [VARIABLE_OVERRIDES_MARKER]: { invoice_prefix: 'RUSH-', tax_rate: 0.2 } })
    expect(JSON.stringify(variables)).toBe(before)
  })

  it('keeps the internal overrides marker out of the trigger data nodes can read', () => {
    const { visibleTriggerData } = resolveRunWorkflowVariables(variables, { orderId: 42, [VARIABLE_OVERRIDES_MARKER]: { tax_rate: 0.2 } })
    expect(visibleTriggerData).toEqual({ orderId: 42 })
  })

  it('throws when stored overrides no longer match the definition, so the run fails visibly', () => {
    expect(() => resolveRunWorkflowVariables(variables, { [VARIABLE_OVERRIDES_MARKER]: { removed_variable: 'x' } })).toThrow('Invalid workflow variable overrides')
  })
})

describe('overrides cannot be forged by a caller', () => {
  it('an external trigger payload loses any overrides marker it carries', () => {
    const forged = { body: 'hi', [VARIABLE_OVERRIDES_MARKER]: { tax_rate: 0 } }
    const normalized = normalizeExecutionTriggerData('webhook', forged)
    expect(normalized).not.toHaveProperty(VARIABLE_OVERRIDES_MARKER)
    expect(normalized.body).toBe('hi')
  })

  it('the engine adds overrides only after normalizing, and the execute route validates them', () => {
    const engine = readSource('src/services/execution-engine.ts')
    expect(engine).toContain('const normalizedTriggerData = normalizeExecutionTriggerData(')
    expect(engine).toContain('[VARIABLE_OVERRIDES_MARKER]: params.variableOverrides')
    const route = readSource('src/app/api/v1/workflows/[id]/execute/route.ts')
    expect(route).toContain('validateVariableOverrides(declared, parsed.data.variableOverrides)')
    expect(route).toContain('error: publishedError')
    expect(route).toContain("if (publishedError) return serviceUnavailable('Published workflow definition is temporarily unavailable')")
    expect(route).toContain('variableOverrides,')
    expect(readSource('src/lib/validations.ts')).toContain('variableOverrides: z.record(z.string(), z.unknown()).optional()')
  })
})

describe('the run dialog sends only changed values', () => {
  it('the canvas offers the dialog and the store sends variableOverrides with the execute call', () => {
    const canvas = readSource('src/components/canvas/canvas-editor.tsx')
    expect(canvas).toContain('Run with variable values')
    expect(canvas).toContain('onRun={overrides => { void handleRun(false, overrides) }}')
    const store = readSource('src/lib/store.ts')
    expect(store).toContain('...(options?.variableOverrides ? { variableOverrides: options.variableOverrides } : {}),')
  })

  it('the dialog only includes values that differ from the saved default', () => {
    const dialog = readSource('src/components/canvas/run-variables-dialog.tsx')
    expect(dialog).toContain('if (text === initial[variable.name]) continue')
    expect(dialog).toContain('saved defaults stay the same')
  })
})
