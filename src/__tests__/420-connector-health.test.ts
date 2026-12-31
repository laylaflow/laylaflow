import { describe, expect, test } from 'bun:test'
import snapshot from '@/services/connector-contract-snapshot.json'
import { buildConnectorHealth, type ContractSnapshot, type CredentialHealthInput } from '@/services/connector-health'
import { PRIORITY_PROBES, runPriorityContractChecks } from '@/services/connector-verification'

const snap = snapshot as ContractSnapshot
const NOW = Date.parse('2026-12-31T12:00:00Z')
const cred = (over: Partial<CredentialHealthInput> = {}): CredentialHealthInput => ({
  id: 'c1', integration_id: 'stripe', name: 'Stripe live', is_valid: true, last_tested_at: '2026-12-30T00:00:00Z',
  last_error: null, token_expires_at: null, token_refresh_error: null, ...over,
})
const entry = (key: string, credentials: CredentialHealthInput[] = [], registry?: Parameters<typeof buildConnectorHealth>[0]['registry'], s: ContractSnapshot | null = snap) =>
  buildConnectorHealth({ snapshot: s, credentials, now: NOW, registry }).find(e => e.integration === key)!

describe('connector health status', () => {
  test('the committed snapshot matches a fresh run of the contract checks', async () => {
    const fresh = await runPriorityContractChecks()
    const strip = (reports: typeof fresh) => reports.map(r => ({ i: r.integration, o: r.operation, c: r.checks.map(c => [c.id, c.passed]) }))
    expect(strip(snap.reports)).toEqual(strip(fresh))
    expect(snap.reports.length).toBe(PRIORITY_PROBES.length)
  })

  test('a connector that passes the contract checks is contract_verified, never live_verified', () => {
    const e = entry('stripe')
    expect(e.status).toBe('contract_verified')
    expect(e.liveVerifiedOn).toBeNull()
    expect(e.contractOperations).toEqual(['list_customers'])
  })

  test('only a valid registry entry makes a connector live_verified', () => {
    const good = { stripe: { verifiedOn: '2026-12-30', operations: ['list_customers'], evidence: 'docs/LIVE_TRIAL.md#stripe' } }
    expect(entry('stripe', [], good).status).toBe('live_verified')
    expect(entry('stripe', [], { stripe: { verifiedOn: 'yesterday', operations: ['list_customers'], evidence: 'x' } }).status).toBe('contract_verified')
    expect(entry('stripe', [], { stripe: { verifiedOn: '2026-12-30', operations: [], evidence: 'x' } }).status).toBe('contract_verified')
  })

  test('a connector with no snapshot is unverified', () => {
    expect(entry('stripe', [cred()], undefined, null).status).toBe('unverified')
  })

  test('a failing contract check marks the connector failing and carries the detail', () => {
    const broken: ContractSnapshot = { generatedAt: snap.generatedAt, reports: [{ integration: 'stripe', operation: 'list_customers', passed: false, checks: [{ id: 'rate_limited', passed: false, detail: 'A 429 was not marked retryable' }] }] }
    const e = entry('stripe', [], undefined, broken)
    expect(e.status).toBe('failing')
    expect(e.failedChecks).toEqual([{ id: 'rate_limited', detail: 'A 429 was not marked retryable' }])
  })

  test('all credentials invalid marks the connector failing; one good credential does not', () => {
    expect(entry('stripe', [cred({ is_valid: false })]).status).toBe('failing')
    expect(entry('stripe', [cred({ is_valid: false }), cred({ id: 'c2' })]).status).toBe('contract_verified')
  })

  test('expired tokens and refresh errors are reported with fixed wording', () => {
    const e = entry('stripe', [cred({ token_expires_at: '2026-12-01T00:00:00Z' }), cred({ id: 'c2', token_refresh_error: 'invalid_grant' })])
    expect(e.credentials.map(c => c.authStatus)).toEqual(['expired', 'invalid'])
    expect(e.status).toBe('failing')
  })

  test('raw provider errors and credential data never reach the output', () => {
    const e = entry('stripe', [cred({ is_valid: false, last_error: 'sk_live_SECRET123 rejected', token_refresh_error: 'refresh_token=abc' })])
    expect(JSON.stringify(e)).not.toContain('SECRET123')
    expect(JSON.stringify(e)).not.toContain('refresh_token=abc')
  })

  test('a connector with credentials but no probe is listed as unverified', () => {
    expect(entry('airtable', [cred({ integration_id: 'airtable' })]).status).toBe('unverified')
  })
})
