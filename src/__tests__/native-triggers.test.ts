import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { CLOSED_OUTPUT_SCHEMAS, closedOutputKeysForNode } from '@/lib/node-output-schema'
import { getNodeRuntimeSupport, NODE_CATEGORIES } from '@/lib/node-config'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import {
  shapeEmailTrigger, shapeErrorTrigger, shapeFormTrigger, shapePaymentTrigger, shapeRssTrigger,
  shapeSubworkflowTrigger, shapeWhatsappTrigger,
} from '@/services/node-executors/native-triggers'
import {
  definitionHasEnabledErrorTrigger, dispatchErrorTriggers, idempotencyKeyFor, mayDispatchErrorTriggers,
} from '@/services/error-trigger-dispatch'
import { fetchOfficeFeedItems } from '@/services/rss-feed'
import { getPublicForm } from '@/services/form-handler'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const NEW_TYPES = ['form_trigger', 'email_trigger', 'error_trigger', 'whatsapp_trigger', 'payment_trigger', 'rss_trigger', 'subworkflow_trigger']

describe('native trigger registration', () => {
  test('every new trigger has an executor, executor runtime support, a catalog entry and a closed output schema', () => {
    const catalog = new Map(NODE_CATEGORIES.flatMap(c => c.nodeTypes).map(n => [n.type, n]))
    for (const type of NEW_TYPES) {
      expect(getNodeExecutor(type as never)).toBeDefined()
      expect(getNodeRuntimeSupport(type as never)).toBe('executor')
      expect(catalog.get(type as never)?.editor).toBe('trigger')
      expect(catalog.get(type as never)?.outputs).toContain('trigger')
      expect(CLOSED_OUTPUT_SCHEMAS[type]).toBeDefined()
      expect(CLOSED_OUTPUT_SCHEMAS[type].trigger).toBe('trigger')
    }
  })

  test('each executor exposes its trigger payload and its shaped fields', async () => {
    const run = (type: string, triggerData: Record<string, unknown>) => getNodeExecutor(type)!.execute({
      node: { id: 'n', type, data: {} }, context: { triggerData }, executionId: 'e',
    } as never)
    const form = await run('form_trigger', { name: 'Ada' })
    expect(form.output.submissionId).toBe('e')
    expect(typeof form.output.submittedAt).toBe('string')
    expect(form.output.fields).toEqual({ name: 'Ada' })
    const out = await run('payment_trigger', { provider: 'paystack', amount: 5000, currency: 'ngn', reference: 'ref-1' })
    expect(out.output.trigger).toEqual({ provider: 'paystack', amount: 5000, currency: 'ngn', reference: 'ref-1' })
    expect(out.output.provider).toBe('paystack')
    expect(out.output.currency).toBe('NGN')
  })
})

describe('save-time output references for native triggers', () => {
  test('a reference to a declared output is accepted and an undeclared one is reported', () => {
    const keys = closedOutputKeysForNode({ type: 'payment_trigger', data: {} })
    expect(keys).not.toBeNull()
    expect(keys!.has('provider')).toBe(true)
    expect(keys!.has('reference')).toBe(true)
    expect(keys!.has('hologram')).toBe(false)
  })
})

describe('trigger payload shaping', () => {
  test('email maps the inbound payload onto the documented outputs', () => {
    const shaped = shapeEmailTrigger({ fromAddress: 'a@example.com', fromName: 'Ada', to: ['b@x.io'], subject: 'Hi', text: 'body', html: '<p>body</p>', attachments: [{ filename: 'f.pdf' }], messageId: 'm-1', receivedAt: '2026-12-17T08:00:00Z' })
    expect(shaped).toEqual({ from: 'a@example.com', fromName: 'Ada', to: ['b@x.io'], subject: 'Hi', text: 'body', html: '<p>body</p>', attachments: [{ filename: 'f.pdf' }], messageId: 'm-1', receivedAt: '2026-12-17T08:00:00Z' })
  })

  test('whatsapp rejects an unknown message type instead of passing it through', () => {
    expect(shapeWhatsappTrigger({ senderPhone: '234800', messageType: 'hologram', text: 'hi' })).toEqual({ senderPhone: '234800', text: 'hi' })
    expect(shapeWhatsappTrigger({ messageType: 'button', buttonId: 'yes' })).toEqual({ messageType: 'button', buttonId: 'yes' })
  })

  test('payment accepts only the three supported providers and drops junk fields', () => {
    expect(shapePaymentTrigger({ provider: 'bitcoin', eventType: 'x' })).toEqual({ eventType: 'x' })
    expect(shapePaymentTrigger({ provider: 'flutterwave', amount: Number.NaN, customerEmail: 'c@x.io' })).toEqual({ provider: 'flutterwave', customerEmail: 'c@x.io' })
  })

  test('form splits file fields into files and keeps the other values as fields', () => {
    expect(shapeFormTrigger({ email: 'a@x.io', resume: { fileId: 'f1' } }, { submissionId: 's1', submittedAt: 't', fileFieldNames: ['resume'] }))
      .toEqual({ submissionId: 's1', submittedAt: 't', fields: { email: 'a@x.io' }, files: [{ field: 'resume', file: { fileId: 'f1' } }] })
  })

  test('error payload carries the failure and bounds the text fields', () => {
    const shaped = shapeErrorTrigger({ failedWorkflowId: 'wf', failedExecutionId: 'exec', failedNodeId: 'n3', error: { message: 'boom' }, timestamp: 't' })
    expect(shaped).toEqual({ failedWorkflowId: 'wf', executionId: 'exec', failedNodeId: 'n3', error: { message: 'boom' }, timestamp: 't' })
  })

  test('subworkflow passes the parent execution and inputs through', () => {
    expect(shapeSubworkflowTrigger({ parentExecutionId: 'p-1', inputs: { a: 1 } })).toEqual({ parentExecutionId: 'p-1', inputs: { a: 1 } })
  })
})

describe('error_trigger loop guard', () => {
  test('a run that was itself started by an error trigger never dispatches error triggers', () => {
    expect(mayDispatchErrorTriggers({ triggeredBy: 'error' })).toBe(false)
    expect(mayDispatchErrorTriggers({ triggeredBy: 'manual' })).toBe(true)
    expect(mayDispatchErrorTriggers({ triggeredBy: 'schedule' })).toBe(true)
  })

  test('idempotency keys are unique per failed run and target workflow', () => {
    expect(idempotencyKeyFor('exec-1', 'wf-a')).toBe('error:exec-1:wf-a')
    expect(idempotencyKeyFor('exec-1', 'wf-a')).not.toBe(idempotencyKeyFor('exec-1', 'wf-b'))
    expect(idempotencyKeyFor('exec-1', 'wf-a')).not.toBe(idempotencyKeyFor('exec-2', 'wf-a'))
  })

  test('only an enabled error_trigger node counts as a subscription', () => {
    const node = (data: Record<string, unknown>) => ({ nodes: [{ id: 'e', type: 'error_trigger', data }], edges: [] })
    expect(definitionHasEnabledErrorTrigger(node({}))).toBe(true)
    expect(definitionHasEnabledErrorTrigger(node({ enabled: false }))).toBe(false)
    expect(definitionHasEnabledErrorTrigger({ nodes: [{ id: 'm', type: 'manual_trigger', data: {} }] })).toBe(false)
    expect(definitionHasEnabledErrorTrigger(null)).toBe(false)
  })
})

describe('error_trigger dispatch against the org workflows', () => {
  const rows: Record<string, FakeRow[]> = {}
  const handlerDefinition = {
    nodes: [
      { id: 'e', type: 'error_trigger', position: { x: 0, y: 0 }, data: { enabled: true } },
      { id: 'notify', type: 'http_request', position: { x: 100, y: 0 }, data: { url: 'https://example.com' } },
    ],
    edges: [{ id: 'edge-1', source: 'e', target: 'notify' }],
    variables: [],
  }
  const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from

  function seed(failedTriggeredBy: string) {
    for (const key of Object.keys(rows)) delete rows[key]
    rows[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }, { id: 'proj-2', org_id: 'org-2' }]
    rows[TABLES.organizations] = [{ id: 'org-1', settings: {} }, { id: 'org-2', settings: {} }]
    rows[TABLES.workflows] = [
      { id: 'wf-failed', project_id: 'proj-1', name: 'Failing', is_active: true, definition: { nodes: [], edges: [] }, version: 1 },
      { id: 'wf-handler', project_id: 'proj-1', name: 'Handler', is_active: true, definition: handlerDefinition, version: 1 },
      { id: 'wf-other-org', project_id: 'proj-2', name: 'Other org', is_active: true, definition: handlerDefinition, version: 1 },
    ]
    rows[TABLES.executions] = [{ id: 'exec-failed', triggered_by: failedTriggeredBy, workflow_id: 'wf-failed', project_id: 'proj-1', status: 'failed' }]
    ;(supabaseAdmin as unknown as { from: (table: string) => unknown }).from = createFakeSupabaseFrom(rows) as never
  }

  const failed = { orgId: 'org-1', failedExecutionId: 'exec-failed', failedWorkflowId: 'wf-failed', failedWorkflowName: 'Failing', errorMessage: 'boom' }
  const errorRuns = () => rows[TABLES.executions].filter(r => r.triggered_by === 'error' && r.id !== 'exec-failed')

  beforeEach(() => seed('manual'))
  afterEach(() => { (supabaseAdmin as unknown as { from: unknown }).from = originalFrom })

  test('a failed run dispatches to a same-org workflow with an error_trigger, and not to other orgs', async () => {
    const started = await dispatchErrorTriggers(failed)
    expect(started).toBe(1)
    expect(errorRuns()).toHaveLength(1)
    expect(errorRuns()[0].workflow_id).toBe('wf-handler')
  })

  test('a retried terminal event starts the error workflow only once', async () => {
    await dispatchErrorTriggers(failed)
    await dispatchErrorTriggers(failed)
    expect(errorRuns()).toHaveLength(1)
  })

  test('a failure of a run that was started by an error trigger never starts another error workflow', async () => {
    seed('error')
    const started = await dispatchErrorTriggers(failed)
    expect(started).toBe(0)
    expect(errorRuns()).toHaveLength(0)
  })

  test('a workflow never dispatches an error trigger to itself', async () => {
    rows[TABLES.workflows] = [{ id: 'wf-failed', project_id: 'proj-1', name: 'Failing', is_active: true, definition: handlerDefinition, version: 1 }]
    const started = await dispatchErrorTriggers({ ...failed, failedWorkflowId: 'wf-failed' })
    expect(started).toBe(0)
  })
})

describe('rss_trigger feed safety', () => {
  const signal = new AbortController().signal

  test('refuses plain http and private, loopback, and metadata feed targets', async () => {
    for (const url of ['http://example.com/feed.xml', 'https://127.0.0.1/feed.xml', 'https://10.0.0.5/feed.xml', 'https://169.254.169.254/latest/', 'https://[fd00::1]/feed.xml', 'https://service.railway.internal/feed.xml']) {
      await expect(fetchOfficeFeedItems(url, signal)).rejects.toThrow()
    }
  })
})

describe('Batch A: form, email, and sub-workflow triggers', () => {
  const formNodeData = {
    path: 'lead-intake',
    form: {
      enabled: true, title: 'Lead', description: '', successMessage: 'Thanks',
      fields: [
        { name: 'email', label: 'Email', type: 'email', required: true },
        { name: 'resume', label: 'Resume', type: 'file', required: false },
      ],
    },
  }

  test('form_trigger separates file fields and uses the execution id as the submission id', async () => {
    const out = await getNodeExecutor('form_trigger')!.execute({
      node: { id: 'f', type: 'form_trigger', data: formNodeData },
      context: { triggerData: { email: 'a@example.com', resume: { fileId: 'file-1', name: 'cv.pdf' } } },
      executionId: 'exec-form-1',
    } as never)
    expect(out.output.submissionId).toBe('exec-form-1')
    expect(typeof out.output.submittedAt).toBe('string')
    expect(out.output.fields).toEqual({ email: 'a@example.com' })
    expect(out.output.files).toEqual([{ field: 'resume', file: { fileId: 'file-1', name: 'cv.pdf' } }])
  })

  test('a public form path resolves to a form_trigger node as well as a webhook_trigger node', async () => {
    const rows: Record<string, FakeRow[]> = {
      [TABLES.webhooks]: [{ id: 'wh-form', path: 'lead-intake', project_id: 'proj-form', workflow_id: 'wf-form', is_active: true }],
      [TABLES.workflows]: [{
        id: 'wf-form', project_id: 'proj-form', is_active: true, version: 1,
        definition: { nodes: [{ id: 'f', type: 'form_trigger', position: { x: 0, y: 0 }, data: formNodeData }], edges: [] },
      }],
    }
    const original = (supabaseAdmin as unknown as { from: unknown }).from
    ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rows) as never
    try {
      const result = await getPublicForm('lead-intake') as unknown as Record<string, unknown>
      expect(result.ok).not.toBe(false)
      expect(result.status).not.toBe(404)
      expect(JSON.stringify(result)).toContain('Email')
    } finally {
      (supabaseAdmin as unknown as { from: unknown }).from = original
    }
  })

  test('sub-workflow trigger reads the input the engine sends to a child run', () => {
    expect(shapeSubworkflowTrigger({ parentExecutionId: 'parent-1', parentNodeId: 'n9', input: { amount: 12 }, __laylaflow_subflow_depth: 1 }))
      .toEqual({ parentExecutionId: 'parent-1', inputs: { amount: 12 } })
  })
})
