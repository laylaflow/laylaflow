import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import { readFormConfig, validateFormConfig, validateFormSubmission, type FormConfig } from '@/lib/form-trigger'
import { createFakeDb, type Tables } from './session-route-fixture'

const config = (fields: FormConfig['fields']): FormConfig => ({ enabled: true, title: 'T', description: '', successMessage: 'Thanks', fields })
const f = (name: string, type: FormConfig['fields'][number]['type'] = 'text', extra: Partial<FormConfig['fields'][number]> = {}) => ({ name, label: name, type, required: false, ...extra })

describe('form settings', () => {
  test('reads a trigger step and defaults the thank-you text', () => {
    const c = readFormConfig({ form: { enabled: true, fields: [{ name: 'a', type: 'bogus' }] } })!
    expect(c.enabled).toBe(true)
    expect(c.fields[0].type).toBe('text')
    expect(c.successMessage.length).toBeGreaterThan(0)
    expect(readFormConfig({})).toBeNull()
    expect(readFormConfig({ form: [] })).toBeNull()
  })

  test('rejects empty, duplicate, reserved and badly named fields', () => {
    expect(validateFormConfig(config([]))).toContain('Add at least one field to the form')
    expect(validateFormConfig(config([f('a'), f('a')])).join()).toContain('used twice')
    expect(validateFormConfig(config([f('__proto__')])).length).toBeGreaterThan(0)
    expect(validateFormConfig(config([f('constructor')])).join()).toContain('reserved')
    expect(validateFormConfig(config([f('website')])).join()).toContain('reserved')
    expect(validateFormConfig(config([f('1bad')])).join()).toContain('letters')
    expect(validateFormConfig(config([f('s', 'select', { options: [] })])).join()).toContain('at least one choice')
    expect(validateFormConfig(config([f('ok'), f('pick', 'select', { options: ['a', 'b'] })]))).toEqual([])
  })
})

describe('form submissions', () => {
  const c = config([
    f('name', 'text', { required: true }), f('email', 'email'), f('age', 'number'),
    f('plan', 'select', { options: ['free', 'pro'] }), f('agree', 'checkbox', { required: true }),
    f('site', 'url'), f('phone', 'tel'),
  ])

  test('keeps only declared fields and converts types', () => {
    const r = validateFormSubmission(c, { name: ' Ada ', email: 'a@b.co', age: '36', plan: 'pro', agree: true, admin: true, __proto__: { x: 1 }, extra: 'no' })
    expect(r).toEqual({ ok: true, values: { name: 'Ada', email: 'a@b.co', age: 36, plan: 'pro', agree: true } })
  })

  test('enforces select options, required fields and formats', () => {
    const r = validateFormSubmission(c, { email: 'nope', age: 'x', plan: 'enterprise', site: 'javascript:alert(1)', phone: 'abc' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['age', 'agree', 'email', 'name', 'phone', 'plan', 'site'])
  })

  test('rejects objects and arrays where text is expected', () => {
    const r = validateFormSubmission(c, { name: { a: 1 }, agree: true })
    expect(r.ok).toBe(false)
  })

  test('hostile labels stay plain text in the page source', async () => {
    const src = await Bun.file('src/components/forms/public-form.tsx').text()
    expect(src).not.toContain('dangerouslySetInnerHTML')
    expect(src).not.toContain('innerHTML')
  })
})

describe('public form handler', () => {
  const tables: Tables = {}
  const fake = createFakeDb(tables)
  const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
  let GET: (req: NextRequest, ctx: { params: Promise<{ path: string }> }) => Promise<Response>
  let POST: typeof GET
  const ctx = (path: string) => ({ params: Promise.resolve({ path }) })
  const req = (method: string, body?: unknown, ip = '203.0.113.9') => new NextRequest('http://localhost/api/forms/x', { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: body === undefined ? undefined : JSON.stringify(body) })
  const definition = (form: unknown, type: 'webhook_trigger' | 'form_trigger' = 'webhook_trigger') => ({ nodes: [{ id: 't', type, position: { x: 0, y: 0 }, data: { label: 't', path: 'contact', form } }], edges: [], variables: [] })
  const liveForm = { enabled: true, title: 'Contact', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] }

  beforeAll(async () => {
    ;(supabaseAdmin as any).from = fake.from
    ;(supabaseAdmin as any).rpc = fake.rpc
    ;({ GET, POST } = (await import('@/app/api/forms/[path]/route')) as any)
  })
  afterAll(() => { ;(supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
  beforeEach(() => {
    tables.webhooks = [{ id: 'w1', path: 'contact', project_id: 'p1', workflow_id: 'wf1', is_active: true }]
    tables.workflows = [{ id: 'wf1', project_id: 'p1', is_active: true, is_valid: true, version: 1, definition: definition(liveForm) }]
    tables.executions = []
    // The plan check reads the project's organization and the organization's plan; a missing row fails closed.
    tables.projects = [{ id: 'p1', org_id: 'org-a' }]
    tables.organizations = [{ id: 'org-a', plan: 'free', subscription_status: null, current_period_end: null, plan_code: null }]
  })

  test('shows the form without leaking internal ids', async () => {
    const res = await GET(req('GET'), ctx('contact'))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('Contact')
    expect(text).not.toContain('wf1')
    expect(text).not.toContain('p1')
  })

  test('404 for unknown paths, bad paths, switched-off forms and inactive workflows', async () => {
    expect((await GET(req('GET'), ctx('nope'))).status).toBe(404)
    expect((await GET(req('GET'), ctx('bad path!'))).status).toBe(404)
    tables.workflows[0].definition = definition({ ...liveForm, enabled: false })
    expect((await GET(req('GET'), ctx('contact'))).status).toBe(404)
    tables.workflows[0].definition = definition(liveForm)
    tables.workflows[0].is_active = false
    expect((await POST(req('POST', { values: { name: 'a' } }), ctx('contact'))).status).toBe(404)
  })

  test('answers 422 with per-field errors and starts nothing', async () => {
    const res = await POST(req('POST', { values: {} }, '198.51.100.1'), ctx('contact'))
    expect(res.status).toBe(422)
    expect((await res.json()).errors.name).toBeTruthy()
    expect(tables.executions.length).toBe(0)
  })

  test('honeypot gets a success answer and starts nothing', async () => {
    const res = await POST(req('POST', { values: { name: 'a' }, website: 'http://spam' }, '198.51.100.2'), ctx('contact'))
    expect(res.status).toBe(200)
    expect(tables.executions.length).toBe(0)
  })

  test('a native form_trigger uses the same public form route and starts with a structured field payload', async () => {
    tables.workflows[0].definition = definition(liveForm, 'form_trigger')
    const page = await GET(req('GET'), ctx('contact'))
    expect(page.status).toBe(200)
    const res = await POST(req('POST', { values: { name: ' Ada ', admin: true } }, '198.51.100.6'), ctx('contact'))
    expect(res.status).toBe(200)
    expect(tables.executions.length).toBe(1)
    const row = tables.executions[0]
    const triggerData = row.trigger_data as Record<string, unknown>
    expect(row.triggered_by).toBe('form')
    expect(triggerData.name).toBe('Ada')
    expect(triggerData.fields).toEqual({ name: 'Ada' })
    expect(typeof triggerData.submissionId).toBe('string')
    expect(typeof triggerData.submittedAt).toBe('string')
    expect(triggerData.fields).not.toHaveProperty('admin')
    expect(triggerData.fields).not.toHaveProperty('submissionId')
  })

  test('a valid submission starts one run with only the declared values', async () => {
    const res = await POST(req('POST', { values: { name: ' Ada ', admin: true } }, '198.51.100.5'), ctx('contact'))
    expect(res.status).toBe(200)
    expect(tables.executions.length).toBe(1)
    const row = tables.executions[0]
    expect(row.triggered_by).toBe('form')
    expect(JSON.stringify(row.trigger_data)).toContain('Ada')
    expect(JSON.stringify(row.trigger_data)).not.toContain('admin')
  })

  test('rejects oversized and malformed bodies', async () => {
    const big = await POST(req('POST', { values: { name: 'x'.repeat(70_000) } }, '198.51.100.3'), ctx('contact'))
    expect(big.status).toBe(413)
    const bad = await POST(new NextRequest('http://localhost/api/forms/x', { method: 'POST', body: '{nope', headers: { 'x-forwarded-for': '198.51.100.4' } }), ctx('contact'))
    expect(bad.status).toBe(400)
  })

  test('limits one address to ten submissions a minute', async () => {
    let last = 0
    for (let i = 0; i < 12; i++) last = (await POST(req('POST', { values: {} }, '198.51.100.77'), ctx('contact'))).status
    expect(last).toBe(429)
  })
})

describe('form on the trigger step', () => {
  const step = (form: unknown, type: 'webhook_trigger' | 'form_trigger' = 'webhook_trigger', path = 'contact') => ({ nodes: [{ id: 't', type, position: { x: 0, y: 0 }, data: { label: 't', path, form } }], edges: [], variables: [] }) as never

  test('saving is refused when an enabled form has no fields', async () => {
    const { validateWorkflowDAG } = await import('@/services/dag-validator')
    const bad = validateWorkflowDAG(step({ enabled: true, fields: [] }))
    expect(JSON.stringify(bad)).toContain('Add at least one field')
    const ok = validateWorkflowDAG(step({ enabled: true, fields: [{ name: 'a', label: 'A', type: 'text' }] }))
    expect(JSON.stringify(ok)).not.toContain('form:')
  })

  test('native Form Submission Trigger requires a path and validates its public form fields', async () => {
    const { validateWorkflowDAG } = await import('@/services/dag-validator')
    const missingPath = validateWorkflowDAG(step({ enabled: true, fields: [{ name: 'a', label: 'A', type: 'text' }] }, 'form_trigger', ''))
    expect(JSON.stringify(missingPath)).toContain('requires a public form path')
    const invalidForm = validateWorkflowDAG(step({ enabled: true, fields: [] }, 'form_trigger'))
    expect(JSON.stringify(invalidForm)).toContain('Form Submission Trigger')
    expect(JSON.stringify(invalidForm)).toContain('Add at least one field')
    const valid = validateWorkflowDAG(step({ enabled: true, fields: [{ name: 'a', label: 'A', type: 'text' }] }, 'form_trigger'))
    expect(JSON.stringify(valid)).not.toContain('form:')
  })

  test('the Doctor tells the owner the form is public', async () => {
    const { runDoctorChecks } = await import('@/lib/workflow-doctor')
    const found = runDoctorChecks(step({ enabled: true, fields: [{ name: 'a', label: 'A', type: 'text' }] })).find(x => x.id === 'public-form-t')
    expect(found?.severity).toBe('info')
    expect(runDoctorChecks(step({ enabled: false, fields: [] })).some(x => x.id === 'public-form-t')).toBe(false)
  })
})
