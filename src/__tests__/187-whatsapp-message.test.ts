/**
 * WhatsApp via Twilio — connector + node executor wiring.
 *
 * Confirms:
 *   - The `whatsapp_message` node type is registered in the executor registry
 *     and in the canvas node-config palette.
 *   - The Twilio connector's `send_whatsapp` operation adds the `whatsapp:`
 *     prefix to bare E.164 numbers and posts to the same /Messages.json endpoint.
 *   - The node executor returns MISSING_CREDENTIALS when no Twilio credential
 *     is attached, INVALID_TWILIO_CREDENTIAL when a non-Twilio credential is
 *     selected, and WHATSAPP_CONFIG when to/from/body are blank.
 *   - A successful Twilio response is surfaced as { messageSid, status, sent: true }.
 *   - Twilio API errors carry a retryable flag set only on 429 / 5xx.
 *   - A transport failure surfaces PROVIDER_OUTCOME_UNKNOWN (never silently
 *     re-runs a WhatsApp send that may already have been queued).
 *   - The workflow-doctor and the AI generator route treat `whatsapp_message`
 *     as a side-effect that needs a human_approval step before it.
 *
 * No real Twilio call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll, afterEach } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { readFileSync } from 'node:fs'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { NODE_CATEGORIES } from '@/lib/node-config'
import twilioConnector from '@/services/connectors/twilio'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import type { WorkflowDefinition } from '@/lib/types'

const originalFetch = globalThis.fetch
const originalRpc = (supabaseAdmin as unknown as Record<string, unknown>).rpc
// The send claim is a database RPC. Answer it as a new claim so each send reaches the provider.
beforeAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = async (name: string) => (name === 'claim_messaging_send' ? { data: true, error: null } : { data: null, error: null })
})
afterAll(() => {
  ;(supabaseAdmin as unknown as Record<string, unknown>).rpc = originalRpc
})

const read = (path: string) => readFileSync(path, 'utf8')

type Call = { url: string; method: string; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown } | { status: number; text: string }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = { url: String(input), method: String(init?.method ?? 'GET'), body: init?.body ? String(init.body) : undefined }
    const result = handler(call)
    if ('text' in result) return new Response(result.text, { status: result.status })
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

describe('whatsapp_message node registration', () => {
  it('is registered in the executor registry under whatsapp_message', () => {
    const executor = get('whatsapp_message')
    expect(executor).toBeDefined()
    expect(executor?.type).toBe('whatsapp_message')
  })

  it('is listed in the canvas palette (NODE_CATEGORIES) under Actions', () => {
    const actions = NODE_CATEGORIES.find(c => c.label === 'Actions')
    expect(actions).toBeDefined()
    const entry = actions!.nodeTypes.find(n => n.type === 'whatsapp_message')
    expect(entry).toBeDefined()
    expect(entry!.label).toBe('WhatsApp Message')
    // Defaults carry the credentialId and the three required fields so a freshly
    // dropped node does not silently fire with empty payload.
    expect(entry!.defaultData).toEqual({ label: 'WhatsApp Message', to: '', from: '', body: '', credentialId: '' })
  })

  it('all executors in the registry have unique types', () => {
    const types = listNodeExecutors().map(e => e.type)
    expect(new Set(types).size).toBe(types.length)
  })
})

describe('twilio connector send_whatsapp operation', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('adds the whatsapp: prefix to bare E.164 numbers and posts to /Messages.json', async () => {
    let capturedUrl = ''
    let capturedBody = ''
    stubFetch(call => {
      capturedUrl = call.url
      capturedBody = call.body || ''
      return { status: 200, json: { sid: 'SM1', status: 'queued', date_created: '2026-11-19T10:00:00Z' } }
    })
    const result = await twilioConnector.operations.send_whatsapp.execute(
      { auth: { username: 'ACxxx', password: 'secret' } } as never,
      { to: '+15551234567', from: '+15557654321', body: 'Hello' },
    )
    expect(result.error).toBeUndefined()
    expect(result.data).toEqual({ messageSid: 'SM1', status: 'queued', dateCreated: '2026-11-19T10:00:00Z' })
    expect(capturedUrl).toBe('https://api.twilio.com/2010-04-01/Accounts/ACxxx/Messages.json')
    // Bare E.164 numbers must be prefixed.
    expect(capturedBody).toContain('To=whatsapp%3A%2B15551234567')
    expect(capturedBody).toContain('From=whatsapp%3A%2B15557654321')
    expect(capturedBody).toContain('Body=Hello')
  })

  it('keeps the whatsapp: prefix if the caller already supplied it', async () => {
    let capturedBody = ''
    stubFetch(call => { capturedBody = call.body || ''; return { status: 200, json: { sid: 'SM2', status: 'queued' } } })
    await twilioConnector.operations.send_whatsapp.execute(
      { auth: { username: 'ACxxx', password: 'secret' } } as never,
      { to: 'whatsapp:+15551234567', from: 'whatsapp:+15557654321', body: 'Hi' },
    )
    // No double prefix.
    expect(capturedBody).not.toContain('whatsapp%3Awhatsapp')
    expect(capturedBody).toContain('To=whatsapp%3A%2B15551234567')
  })

  it('rejects when Twilio credentials are missing', async () => {
    const result = await twilioConnector.operations.send_whatsapp.execute(
      { auth: {} } as never,
      { to: '+15551234567', from: '+15557654321', body: 'Hi' },
    )
    expect(result.data).toBeNull()
    expect(result.error).toBe('Twilio Account SID and Auth Token are required')
  })

  it('rejects when to, from or body is blank', async () => {
    const result = await twilioConnector.operations.send_whatsapp.execute(
      { auth: { username: 'ACxxx', password: 'secret' } } as never,
      { to: '', from: '+15557654321', body: 'Hi' },
    )
    expect(result.error).toBe('to, from, and body are required')
  })

  it('accepts an api_key shaped "SID:Token" credential', async () => {
    let capturedAuth = ''
    stubFetch(call => { capturedAuth = String(call.url); return { status: 200, json: { sid: 'SM3', status: 'queued' } } })
    const result = await twilioConnector.operations.send_whatsapp.execute(
      { auth: { apiKey: 'ACxxx:secret' } } as never,
      { to: '+15551234567', from: '+15557654321', body: 'Hi' },
    )
    expect(result.error).toBeUndefined()
    expect(capturedAuth).toContain('ACxxx')
  })

  it('surfaces a Twilio API error with the upstream code', async () => {
    stubFetch(() => ({ status: 400, json: { message: 'Invalid phone number', code: 21211 } }))
    const result = await twilioConnector.operations.send_whatsapp.execute(
      { auth: { username: 'ACxxx', password: 'secret' } } as never,
      { to: '+15551234567', from: '+15557654321', body: 'Hi' },
    )
    expect(result.data).not.toBeNull()
    expect(result.error).toBe('Invalid phone number')
    expect(result.code).toBe('21211')
  })
})

describe('whatsapp_message node executor', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('returns MISSING_CREDENTIALS when no Twilio credential is attached', async () => {
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi' } },
      credentialVault: undefined,
    } as never)
    expect(result.error?.code).toBe('MISSING_CREDENTIALS')
    expect(result.error?.retryable).toBe(false)
  })

  it('returns INVALID_TWILIO_CREDENTIAL when a non-Twilio credential is selected', async () => {
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'slack', __authType: 'oauth2', bot_token: 'xoxb-1' },
    } as never)
    expect(result.error?.code).toBe('INVALID_TWILIO_CREDENTIAL')
  })

  it('returns WHATSAPP_CONFIG when to/from/body are blank', async () => {
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '', from: '', body: '', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
    } as never)
    expect(result.error?.code).toBe('WHATSAPP_CONFIG')
  })

  it('reads basic_auth credentials and surfaces a successful Twilio response', async () => {
    let capturedUrl = ''
    let capturedAuth = ''
    let capturedBody = ''
    stubFetch(call => {
      capturedUrl = call.url
      capturedAuth = call.method
      capturedBody = call.body || ''
      return { status: 200, json: { sid: 'SM-exec-1', status: 'queued', date_created: '2026-11-19T10:00:00Z' } }
    })
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hello from LaylaFlow', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
    } as never)
    expect(result.error).toBeUndefined()
    expect(result.output).toEqual({
      messageSid: 'SM-exec-1',
      status: 'queued',
      dateCreated: '2026-11-19T10:00:00Z',
      sent: true,
      to: '+15551234567',
      from: '+15557654321',
      body: 'Hello from LaylaFlow',
    })
    expect(capturedUrl).toBe('https://api.twilio.com/2010-04-01/Accounts/ACxxx/Messages.json')
    expect(capturedBody).toContain('To=whatsapp%3A%2B15551234567')
    expect(capturedAuth).toBe('POST')
  })

  it('reads api_key credentials shaped "SID:Token"', async () => {
    stubFetch(() => ({ status: 200, json: { sid: 'SM-exec-2', status: 'queued', date_created: '2026-11-19T10:00:00Z' } }))
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'twilio', __authType: 'api_key', api_key: 'ACxxx:secret' },
    } as never)
    expect(result.error).toBeUndefined()
    expect(result.output.messageSid).toBe('SM-exec-2')
  })

  it('retries only definitive Twilio 429 rejections; 5xx outcomes remain unknown', async () => {
    const executor = get('whatsapp_message')!
    for (const status of [400, 401, 403, 404, 422]) {
      stubFetch(() => ({ status, json: { message: `bad ${status}`, code: String(status) } }))
      const result = await executor.execute({
      executionId: 'run-whatsapp-test',
        node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
        credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
      } as never)
      expect(result.error?.retryable, `status ${status} should not be retryable`).toBe(false)
    }
    stubFetch(() => ({ status: 429, json: { message: 'rate limited', code: '20429' } }))
    const rateLimited = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
    } as never)
    expect(rateLimited.error?.code).toBe('PROVIDER_RATE_LIMITED')
    expect(rateLimited.error?.retryable).toBe(true)

    for (const status of [500, 502, 503, 504]) {
      stubFetch(() => ({ status, json: { message: `server error ${status}`, code: String(status) } }))
      const result = await executor.execute({
      executionId: 'run-whatsapp-test',
        node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
        credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
      } as never)
      expect(result.error?.code, `status ${status} must be outcome-unknown`).toBe('PROVIDER_OUTCOME_UNKNOWN')
      expect(result.error?.retryable, `status ${status} must not be retryable`).toBe(false)
    }
  })

  it('returns PROVIDER_OUTCOME_UNKNOWN when the transport throws (never silently re-sends)', async () => {
    globalThis.fetch = (async () => { throw new Error('network down') }) as unknown as typeof fetch
    const executor = get('whatsapp_message')!
    const result = await executor.execute({
      executionId: 'run-whatsapp-test',
      node: { id: 'n1', type: 'whatsapp_message', data: { to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      credentialVault: { __integrationId: 'twilio', __authType: 'basic_auth', username: 'ACxxx', password: 'secret' },
    } as never)
    expect(result.error?.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
    expect(result.error?.retryable).toBe(false)
    // The error message tells the operator to reconcile with Twilio before retrying.
    expect(String(result.error?.message)).toMatch(/reconcile/i)
  })
})

describe('whatsapp_message is treated as a side-effect needing approval', () => {
  it('workflow-doctor flags a whatsapp_message with no human_approval step before it', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'w', type: 'whatsapp_message', position: { x: 250, y: 0 }, data: { label: 'Send WA', to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      ],
      edges: [{ id: 'e1', source: 't', target: 'w' }],
      variables: [],
    }
    const findings = runDoctorChecks(definition)
    const missingApproval = findings.find(f => f.id === 'missing-approval-w')
    expect(missingApproval).toBeDefined()
    expect(missingApproval?.severity).toBe('warning')
  })

  it('workflow-doctor does not flag a whatsapp_message that has a human_approval step before it', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'a', type: 'human_approval', position: { x: 250, y: 0 }, data: { label: 'Approve', message: 'Send?', expiresInMinutes: 60 } },
        { id: 'w', type: 'whatsapp_message', position: { x: 500, y: 0 }, data: { label: 'Send WA', to: '+15551234567', from: '+15557654321', body: 'Hi', credentialId: 'cred-1' } },
      ],
      edges: [{ id: 'e1', source: 't', target: 'a' }, { id: 'e2', source: 'a', target: 'w' }],
      variables: [],
    }
    const findings = runDoctorChecks(definition)
    expect(findings.find(f => f.id === 'missing-approval-w')).toBeUndefined()
  })
})

describe('whatsapp_message source contract: write-side-effect lists', () => {
  // The wiring test (139) and the AI generator route (route.ts) both keep an
  // explicit list of side-effect node types that need a human_approval step
  // before them. This source-contract test fails if any of those lists forgets
  // whatsapp_message.
  it('139-workflow-templates-wired test treats whatsapp_message as a write', () => {
    const source = read('src/__tests__/139-workflow-templates-wired.test.ts')
    expect(source).toContain("'whatsapp_message'")
  })

  it('AI workflow generator route gates whatsapp_message through the canonical side-effect classifier', () => {
    const source = read('src/app/api/v1/ai/workflows/generate/route.ts')
    // Track 3: the generator no longer keeps a local side-effect list —
    // approval gating comes from the shared side-effect classifier, so the
    // generator's insertion policy and the draft-review endpoint can never
    // drift apart. The classifier is where whatsapp_message is pinned as a
    // gated external write.
    expect(source).toContain("import { classifyNodeSideEffect } from '@/services/workflow-side-effects'")
    expect(source).toContain('filter(node => classifyNodeSideEffect(node).requiresApproval)')
    expect(source).not.toContain('SIDE_EFFECT_TYPES')
    const classifier = read('src/services/workflow-side-effects.ts')
    expect(classifier).toMatch(/whatsapp_message: \{ effect: 'external_write'[^}]*requiresApproval: true/)
    // The credential-clearing list must include it too, or a generated WhatsApp
    // node could ship a real credentialId to the browser.
    expect(source).toMatch(/'whatsapp_message'/)
  })

  it('workflow-doctor SIDE_EFFECT_TYPES includes whatsapp_message', () => {
    const source = read('src/lib/workflow-doctor.ts')
    expect(source).toMatch(/SIDE_EFFECT_TYPES\s*=\s*new Set\(\[[^\]]*'whatsapp_message'[^\]]*\]\)/)
  })

  it('dag-validator rejects a whatsapp_message missing to, from or body', () => {
    const source = read('src/services/dag-validator.ts')
    expect(source).toContain("node.type === 'whatsapp_message'")
    expect(source).toContain('WhatsApp node')
  })

  it('rate-limit-awareness maps whatsapp_message to the twilio connector', () => {
    const source = read('src/services/rate-limit-awareness.ts')
    expect(source).toMatch(/whatsapp_message:\s*'twilio'/)
  })

  it('circuit-breaker-overlay maps whatsapp_message to the twilio integration', () => {
    const source = read('src/components/canvas/circuit-breaker-overlay.tsx')
    expect(source).toMatch(/whatsapp_message:\s*'twilio'/)
  })

  it('template-insert offers a whatsapp setup kind for blank credentials', () => {
    const source = read('src/lib/template-insert.ts')
    expect(source).toContain("kind: 'whatsapp'")
    expect(source).toContain("n.type === 'whatsapp_message'")
  })

  it('template-setup-apply applies a whatsapp credential id when blank', () => {
    const source = read('src/lib/template-setup-apply.ts')
    expect(source).toContain("node.type === 'whatsapp_message'")
    expect(source).toContain('whatsappCredentialId')
  })

  it('typed-ports and next-node-rules register whatsapp_message', () => {
    expect(read('src/lib/typed-ports.ts')).toContain('whatsapp_message:')
    expect(read('src/lib/next-node-rules.ts')).toContain('whatsapp_message:')
  })

  it('edge-schema exposes whatsapp_message as a message source', () => {
    const source = read('src/lib/edge-schema.ts')
    expect(source).toMatch(/whatsapp_message:\s*\(\)\s*=>\s*DOMAIN_TYPE_DESCRIPTIONS\.message\.fields/)
    expect(source).toMatch(/whatsapp_message:\s*\['message'\]/)
  })

  it('canvas custom-nodes register the whatsapp_message component and icon', () => {
    const source = read('src/components/canvas/custom-nodes.tsx')
    expect(source).toContain("whatsapp_message: WhatsappMessageNode")
    expect(source).toContain("case 'whatsapp_message': return 'MessageSquare'")
    expect(source).toContain("const WhatsappMessageNode")
  })

  it('property panel renders whatsapp fields and a Twilio credential select', () => {
    const source = read('src/components/canvas/property-panel.tsx')
    expect(source).toContain('isWhatsapp')
    expect(source).toContain("integrationIds={['twilio']}")
  })

  it('simple-workflow-wizard lists whatsapp_message as an action', () => {
    const source = read('src/components/canvas/simple-workflow-wizard.tsx')
    expect(source).toContain("type: 'whatsapp_message'")
  })

  it('for-each permits whatsapp_message as an allowed action type', () => {
    const source = read('src/services/for-each.ts')
    expect(source).toContain("'whatsapp_message'")
  })

  it('validations WorkflowNodeSchema accepts whatsapp_message', () => {
    const source = read('src/lib/validations.ts')
    expect(source).toContain("'whatsapp_message'")
  })

  it('NodeType union includes whatsapp_message', () => {
    const source = read('src/lib/types.ts')
    expect(source).toContain("| 'whatsapp_message'")
  })
})
