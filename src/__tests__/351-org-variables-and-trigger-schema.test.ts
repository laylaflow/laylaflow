import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateVariableKey, validateVariableValue } from '@/lib/org-variables'
import { checkPayload, parseSchemaText, readTriggerSchema } from '@/lib/trigger-schema'
import { resolveWorkflowTemplates } from '@/services/workflow-template'
import { mergeWorkflowNodeOutput } from '@/services/workflow-context'

describe('variables', () => {
  test('names start with a letter and stay simple', () => {
    expect(validateVariableKey(' SUPPORT_EMAIL ')).toEqual({ ok: true, key: 'SUPPORT_EMAIL' })
    for (const bad of ['', '1abc', 'has space', 'a.b', 'x'.repeat(65), 5]) expect(validateVariableKey(bad).ok).toBe(false)
  })
  test('values are text up to 2000 characters', () => {
    expect(validateVariableValue('').ok).toBe(true)
    expect(validateVariableValue('x'.repeat(2001)).ok).toBe(false)
    expect(validateVariableValue(5).ok).toBe(false)
  })
  test('{{vars.NAME}} reads organization variables, exactly or inside text', () => {
    const context = { triggerData: {}, vars: { SUPPORT_EMAIL: 'help@acme.co', LIMIT: '5' } }
    expect(resolveWorkflowTemplates('{{vars.SUPPORT_EMAIL}}', context)).toBe('help@acme.co')
    expect(resolveWorkflowTemplates('Mail {{ vars.SUPPORT_EMAIL }} (max {{vars.LIMIT}})', context)).toBe('Mail help@acme.co (max 5)')
    expect(resolveWorkflowTemplates('{{vars.MISSING}}', context)).toBe('')
    expect(resolveWorkflowTemplates('{{vars.__proto__.x}}', context)).toBe('')
  })
  test('a step can never replace the variables, by output field or by step name', () => {
    const context = { triggerData: {}, vars: { A: '1' } }
    const merged = mergeWorkflowNodeOutput(context, 'node-1', { vars: { A: 'hacked' }, other: 1 })
    expect(merged.vars).toEqual({ A: '1' })
    expect(merged.other).toBe(1)
    expect(mergeWorkflowNodeOutput(context, 'vars', { x: 1 }).vars).toEqual({ A: '1' })
  })
  test('explicit node and Data Store namespaces resolve structured values', () => {
    let context: Record<string, unknown> = { triggerData: {}, vars: { ACCOUNT: 'acme' } }
    context = mergeWorkflowNodeOutput(context, 'lookup-customer', { customer: { id: 42, name: 'Ada' } })
    expect(resolveWorkflowTemplates('{{nodes.lookup-customer.customer.name}}', context)).toBe('Ada')
    expect(resolveWorkflowTemplates<unknown>('{{lookup-customer.customer.id}}', context)).toBe(42)

    context = mergeWorkflowNodeOutput(context, 'read-customer', {
      store: 'Customer Records',
      key: 'customer-42',
      value: { name: 'Ada', active: true },
    })
    expect(resolveWorkflowTemplates('{{store["Customer Records"]["customer-42"].name}}', context)).toBe('Ada')
    expect(resolveWorkflowTemplates<unknown>('{{store["Customer Records"]["customer-42"]}}', context)).toEqual({ name: 'Ada', active: true })

    // Runtime indexes are deliberately non-enumerable; they must be recoverable
    // after ordinary context copies and from the durable node-output checkpoint.
    const copied = { ...context }
    expect(resolveWorkflowTemplates<unknown>('{{store["Customer Records"]["customer-42"].active}}', copied)).toBe(true)
    const next = mergeWorkflowNodeOutput(copied, 'next-step', { ok: true })
    expect(resolveWorkflowTemplates('{{nodes.lookup-customer.customer.name}}', next)).toBe('Ada')
    expect(resolveWorkflowTemplates('{{store["Customer Records"]["customer-42"].name}}', next)).toBe('Ada')
  })

  test('secret material is never exposed through template interpolation', () => {
    const context = { triggerData: {}, secrets: { API_TOKEN: 'do-not-render' } }
    expect(resolveWorkflowTemplates('{{secrets.API_TOKEN}}', context)).toBe('')
  })
  test('the engine loads them per run and the API is admin-only for writes', () => {
    expect(readFileSync('src/services/execution-engine.ts', 'utf8')).toContain('vars: await loadOrgVariables(executionOrgId, runEnvironment)')
    const route = readFileSync('src/app/api/v1/variables/route.ts', 'utf8')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain('ctx.orgId')
  })
})

describe('trigger schema', () => {
  test('reads one field per line with a type and required flag', () => {
    const { fields, errors } = parseSchemaText('customer.email: string, required\namount: number\nitems: array\nnote')
    expect(errors).toEqual([])
    expect(fields).toEqual([
      { path: 'customer.email', type: 'string', required: true },
      { path: 'amount', type: 'number', required: false },
      { path: 'items', type: 'array', required: false },
      { path: 'note', type: 'any', required: false },
    ])
  })
  test('explains bad lines', () => {
    expect(parseSchemaText('a b: string').errors[0]).toContain('not a field name')
    expect(parseSchemaText('a: color').errors[0]).toContain('not a type')
    expect(parseSchemaText('a: string\na: number').errors[0]).toContain('twice')
  })
  test('passes a good payload and names what is wrong otherwise', () => {
    const { fields } = parseSchemaText('customer.email: string, required\namount: number\nitems: array')
    expect(checkPayload(fields, { customer: { email: 'a@b.co' }, amount: 5, items: [] })).toEqual([])
    expect(checkPayload(fields, { amount: 'abc', items: 'x' })).toEqual(['"customer.email" is required', '"amount" must be a number', '"items" must be a array'])
    expect(checkPayload(fields, 'plain text')).toContain('"customer.email" is required')
  })
  test('form-style text is accepted for numbers and booleans, optional fields may be absent', () => {
    const { fields } = parseSchemaText('qty: integer\nok: boolean\nnote: string')
    expect(checkPayload(fields, { qty: '3', ok: 'true' })).toEqual([])
    expect(checkPayload(fields, { qty: '3.5' })).toEqual(['"qty" must be a whole number'])
  })
  test('only checks when switched on, for the trigger that owns the path', () => {
    const definition = { nodes: [
      { type: 'webhook_trigger', data: { path: 'a', checkPayload: true, payloadSchema: 'x: string, required' } },
      { type: 'webhook_trigger', data: { path: 'b', payloadSchema: 'x: string, required' } },
    ] }
    expect(readTriggerSchema(definition, 'a').length).toBe(1)
    expect(readTriggerSchema(definition, 'b')).toEqual([])
  })
  test('the handler refuses a bad body with 400 before reserving the delivery', () => {
    const handler = readFileSync('src/services/webhook-handler.ts', 'utf8')
    // The published snapshot decides what the webhook expects (draft / publish
    // model): the schema check reads serveDefinition, resolved from
    // published_definition before the plan limit gates the delivery.
    expect(handler.indexOf('readTriggerSchema(serveDefinition, path)')).toBeGreaterThan(0)
    expect(handler.indexOf('readTriggerSchema(serveDefinition, path)')).toBeLessThan(handler.indexOf('Plan run limit. Checked before the delivery is reserved'))
  })
})
