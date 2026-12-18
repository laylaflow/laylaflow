import { describe, expect, it } from 'bun:test'
import { buildPreviewContext, previewExpression, SECRET_PREVIEW } from '@/services/expression-preview'
import type { WorkflowDefinition } from '@/lib/types'

const definition = {
  nodes: [
    { id: 'lookup', type: 'http_request', data: {}, position: { x: 0, y: 0 } },
    { id: 'send', type: 'gmail_send', data: {}, position: { x: 0, y: 0 } },
  ],
  edges: [{ id: 'e1', source: 'lookup', target: 'send' }],
  variables: [{ id: 'v1', name: 'currency', type: 'string', defaultValue: 'NGN' }],
} as unknown as WorkflowDefinition

const context = buildPreviewContext({
  definition,
  nodeId: 'send',
  outputs: { lookup: { customer: { email: 'alex@company.com' }, total: 4 } },
  variables: [
    { key: 'API_TOKEN', value: '', hasValue: true, environment: 'all' },
    { key: 'REGION', value: 'eu-west', environment: 'all' },
  ],
})

describe('expression preview', () => {
  it('resolves upstream step output, organization variables and workflow defaults', () => {
    expect(previewExpression('Hi {{ lookup.customer.email }}', context)).toBe('Hi alex@company.com')
    expect(previewExpression('{{ vars.REGION }} {{ workflow.currency }}', context)).toBe('eu-west NGN')
    expect(previewExpression('{{ round(lookup.total * 1.075, 2) }}', context)).toBe('4.3')
  })

  it('shows secret values as masked and never reads them', () => {
    expect(previewExpression('Token: {{ vars.API_TOKEN }}', context)).toBe(`Token: ${SECRET_PREVIEW}`)
    expect(context.vars).toEqual({ API_TOKEN: SECRET_PREVIEW, REGION: 'eu-west' })
  })

  it('only includes steps upstream of the field', () => {
    const own = buildPreviewContext({ definition, nodeId: 'lookup', outputs: { send: { x: 1 } }, variables: [] })
    expect(own.send).toBeUndefined()
  })
})
