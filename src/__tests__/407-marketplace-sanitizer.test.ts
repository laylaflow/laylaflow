// Marketplace sanitizer security assertions (services/marketplace-publisher.ts).
//
// These tests pin the exact security behavior of the publish pipeline: nothing
// from the seller's tenant may survive into a published snapshot, and any
// residual secret BLOCKS publishing rather than being silently rewritten.
import { describe, expect, test } from 'bun:test'
import { marketplaceChecksum, sanitizeWorkflowForMarketplace } from '@/services/marketplace-publisher'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, type: string, data: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data }) as WorkflowDefinition['nodes'][number]

const trigger = () => node('t1', 'webhook_trigger', { path: 'seller-private-path' })
/** Chain t1 → n1 → n2 … so the artifact passes DAG validation like a real workflow. */
const withEdges = (nodes: WorkflowDefinition['nodes']): WorkflowDefinition =>
  ({
    nodes,
    edges: nodes.slice(1).map((n, i) => ({ id: `e${i}`, source: i === 0 ? 't1' : nodes[i].id, target: n.id })),
    variables: [],
  }) as unknown as WorkflowDefinition

describe('credential and vault material', () => {
  test('a bound credential becomes a declarative requirement, and the id is gone', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'integration_action', { integration: 'openai', credentialId: 'cred-uuid-1', operation: 'chat' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const action = result.definition.nodes.find(n => n.id === 'a1')
    expect(action && (action.data as Record<string, unknown>).credentialId).toBeUndefined()
    expect(result.required_integrations).toContain('openai')
    expect(result.cleared).toContain('credential connections')
  })

  test('vault references are stripped the same way', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'integration_action', { integration: 'slack', vault_ref: 'vault-row-9' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const action = result.definition.nodes.find(n => n.id === 'a1')
    expect(action && (action.data as Record<string, unknown>).vault_ref).toBeUndefined()
  })

  test('nested credential ids inside arbitrary config objects are removed', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'http_request', { url: 'https://api.example.com', options: { nested: { credentialId: 'cred-x', orgId: 'org-123' } } }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const serialized = JSON.stringify(result.definition)
    expect(serialized).not.toContain('cred-x')
    expect(serialized).not.toContain('org-123')
  })
})

describe('tenant identifiers and endpoints', () => {
  test('org, project and user identifier keys are removed at any depth', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { orgId: 'org-abc', project_id: 'proj-1', userId: 'u-7', user_id: 'u-8', keep: 'yes' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const serialized = JSON.stringify(result.definition)
    for (const leak of ['org-abc', 'proj-1', 'u-7', 'u-8']) expect(serialized).not.toContain(leak)
    expect((result.definition.nodes[1].data as Record<string, unknown>).keep).toBe('yes')
  })

  test('the seller trigger path and form passcode are cleared', () => {
    const result = sanitizeWorkflowForMarketplace({ nodes: [node('f1', 'form_trigger', { path: 'seller-form-path', formPasscode: 'hunter2-secret', title: 'Contact us' })], edges: [], variables: [] } as unknown as WorkflowDefinition)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const serialized = JSON.stringify(result.definition)
    expect(serialized).not.toContain('seller-private-path')
    expect(serialized).not.toContain('seller-form-path')
    expect(serialized).not.toContain('hunter2-secret')
    expect(result.cleared).toContain('form passcodes')
  })

  test('cross-tenant workflow, form, connector and store ids are stripped', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('s1', 'sub_workflow', { workflowId: 'wf-c53c451e-b1c0-a1cf', connectorId: 'conn-9', formId: 'form-2', storeId: 'store-3', structureId: 'struct-4' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const serialized = JSON.stringify(result.definition)
    for (const leak of ['wf-c53c451e-b1c0-a1cf', 'conn-9', 'form-2', 'store-3', 'struct-4']) expect(serialized).not.toContain(leak)
  })
})

describe('secrets typed into the workflow', () => {
  test('secret-valued keys are emptied and secret headers dropped', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('h1', 'http_request', {
        url: 'https://api.example.com/v1',
        client_secret: 'cs_live_abcdef123456',
        signing: 'whsec_0123456789abcdef',
        headers: { accept: 'application/json', authorization: 'Bearer abc' },
      }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.definition.nodes[1].data as Record<string, unknown>
    expect(data.client_secret).toBe('')
    expect(data.signing).toBe('')
    expect(Object.keys(data.headers as Record<string, unknown>)).toEqual(['accept'])
    expect(result.cleared).toContain('secret headers')
  })

  test('secret variable values never travel; names become requirements', () => {
    const definition = {
      nodes: [trigger(), node('a1', 'action', { message: 'hi {{vars.OWNER_EMAIL}}' })],
      edges: [{ id: 'e1', source: 't1', target: 'a1' }],
      variables: [
        { id: 'v1', name: 'OWNER_EMAIL', type: 'string', defaultValue: 'boss@seller.example', isSecret: true },
        { id: 'v2', name: 'api_key_plain', type: 'string', defaultValue: 'sk-noflag-but-secret-name' },
        { id: 'v3', name: 'locale', type: 'string', defaultValue: 'en' },
      ],
    } as unknown as WorkflowDefinition
    const result = sanitizeWorkflowForMarketplace(definition)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const serialized = JSON.stringify(result.definition)
    expect(serialized).not.toContain('boss@seller.example')
    expect(serialized).not.toContain('sk-noflag-but-secret-name')
    expect(result.required_variables.map(v => v.name).sort()).toEqual(['OWNER_EMAIL', 'api_key_plain'])
    expect(result.required_variables.find(v => v.name === 'OWNER_EMAIL')?.isSecret).toBe(true)
    // The referenced variable name is a requirement even without a definition entry.
    expect(result.required_variables.map(v => v.name)).toContain('OWNER_EMAIL')
    expect(result.definition.variables.find(v => v.name === 'locale')?.defaultValue).toBe('en')
  })

  test('a residual OpenAI key blocks publishing instead of being rewritten', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { prompt: 'use this key sk-projTq3BlbG9vZm9vZm9vZm9vZm9v' }),
    ]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.findings.some(f => f.toLowerCase().includes('api key'))).toBe(true)
    // The finding names the format, never the value.
    expect(result.findings.join(' ')).not.toContain('sk-projTq3BlbG9vZm9vZm9vZm9v')
  })

  test('every known secret format blocks publishing', () => {
    const samples: Array<[string, string]> = [
      ['stripe key', 'sk_live_abcdefghij123456'],
      ['stripe webhook secret', 'whsec_abcdefghij123456'],
      ['laylaflow token', 'lf_live_abcdefghij123456'],
      ['aws key', 'AKIAIOSFODNN7EXAMPLE'],
      ['slack token', 'xoxb-123456789012-abcdefghijklmnop'],
      ['github token', 'ghp_AbcdEfghIjKlMnOpQrStUvWx1234567890'],
      ['google key', 'AIzaSyA1234567890abcdefghijklmnopqrstuv'],
      ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'],
      ['private key', '-----BEGIN RSA PRIVATE KEY-----'],
      ['database url', 'postgres://admin:s3cret@db.example.com:5432/app'],
      ['bearer token', 'Bearer abcdefghijklmnopqrstuvwxyz123456'],
    ]
    for (const [name, secret] of samples) {
      const result = sanitizeWorkflowForMarketplace(withEdges([
        trigger(),
        node('a1', 'action', { note: `config ${secret}` }),
      ]))
      expect(result.ok, `${name} must be blocked`).toBe(false)
    }
  })

  test('a high-entropy run in a non-identifier key blocks publishing', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { authValue: 'Zx9Kd2Pq7Rt5Wv3Yb8Mc4Ng6Jh1Fs0Ln2' }),
    ]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.findings.some(f => f.includes('authValue'))).toBe(true)
  })

  test('opaque identifier values under id-shaped keys do not block publishing', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { cursorId: 'Zx9Kd2Pq7Rt5Wv3Yb8Mc4Ng6Jh1Fs0Ln2', note: 'plain text is fine here' }),
    ]))
    expect(result.ok).toBe(true)
  })
})

describe('personal contact literals', () => {
  test('email addresses are redacted but expressions are left alone', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { to: 'ceo@seller-company.example', text: 'alert {{ webhook.trigger.customer_email }} please' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.definition.nodes[1].data as Record<string, unknown>
    expect(data.to).toBe('')
    expect(data.text).toBe('alert {{ webhook.trigger.customer_email }} please')
  })

  test('phone-shaped values are redacted; timestamps and amounts are not', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { phone: '+234 801 234 5678', interval: '300', memo: 'order 123456789 total' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.definition.nodes[1].data as Record<string, unknown>
    expect(data.phone).toBe('')
    expect(data.interval).toBe('300')
    expect(data.memo).toBe('order 123456789 total')
  })

  test("the seller's LaylaFlow webhook and form URLs are stripped", () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'http_request', { url: 'https://api.vendor.example/ping', note: 'https://app.laylaflow.com/api/webhooks/8f2c1a9b' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const data = result.definition.nodes[1].data as Record<string, unknown>
    expect(data.url).toBe('https://api.vendor.example/ping')
    expect(data.note).toBe('')
  })
})

describe('extraction and checksum', () => {
  test('data store nodes become provisioning requirements', () => {
    const result = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('d1', 'data_store', { ln: 'leads_pipeline' }),
    ]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.required_data_stores).toEqual([{ name: 'leads_pipeline', description: '' }])
  })

  test('the checksum is a stable sha256 of the canonical artifact', () => {
    const definition = withEdges([trigger(), node('a1', 'action', { greeting: 'hello' })])
    const first = sanitizeWorkflowForMarketplace(definition)
    const second = sanitizeWorkflowForMarketplace(definition)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.checksum_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(first.checksum_sha256).toBe(second.checksum_sha256)
    // Key order inside node data does not change the checksum.
    const reordered = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { greeting: 'hello', extra: 1 }),
      node('a2', 'action', { note: 'x' }),
    ]))
    expect(reordered.ok).toBe(true)
    if (!reordered.ok) return
    expect(reordered.checksum_sha256).not.toBe(first.checksum_sha256)
    const equivalent = sanitizeWorkflowForMarketplace(withEdges([
      trigger(),
      node('a1', 'action', { extra: 1, greeting: 'hello' }),
      node('a2', 'action', { note: 'x' }),
    ]))
    expect(equivalent.ok).toBe(true)
    if (!equivalent.ok) return
    expect(equivalent.checksum_sha256).toBe(reordered.checksum_sha256)
    expect(marketplaceChecksum({ a: 1, b: 2 })).toBe(marketplaceChecksum({ b: 2, a: 1 }))
  })

  test('seller annotations never travel', () => {
    const definition = { ...withEdges([trigger()]), annotations: [{ id: 'note1', text: 'call me at +234...' }] } as unknown as WorkflowDefinition
    const result = sanitizeWorkflowForMarketplace(definition)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(JSON.stringify(result.definition)).not.toContain('call me at')
  })

  test('an invalid DAG is refused with findings, not thrown', () => {
    const result = sanitizeWorkflowForMarketplace({ nodes: 'not-a-list', edges: [] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.findings.length).toBeGreaterThan(0)
  })

  test('an oversized definition is refused', () => {
    const big = 'x'.repeat(2_100_000)
    const result = sanitizeWorkflowForMarketplace(withEdges([node('a1', 'action', { text: big })]))
    expect(result.ok).toBe(false)
  })
})
