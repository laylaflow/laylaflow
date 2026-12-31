import { describe, expect, test } from 'bun:test'
import { PRIORITY_PROBES, runContractChecks, runPriorityContractChecks, SECRET_SENTINEL } from '@/services/connector-verification'
import { isReadOperationKey } from '@/lib/write-operations'

describe('connector contract checks (priority connectors, mocked provider)', () => {
  test('every priority connector passes every contract check', async () => {
    const reports = await runPriorityContractChecks()
    expect(reports.length).toBe(PRIORITY_PROBES.length)
    const failures = reports.flatMap(r => r.checks.filter(c => !c.passed).map(c => `${r.integration}.${r.operation} ${c.id}: ${c.detail}`))
    expect(failures).toEqual([])
  })

  test('probes only use read-only operations', () => {
    for (const probe of PRIORITY_PROBES) expect(isReadOperationKey(probe.operation)).toBe(true)
  })

  test('read_ operations are treated as reads so a 503 stays retryable', () => {
    expect(isReadOperationKey('read_rows')).toBe(true)
    expect(isReadOperationKey('read_emails')).toBe(true)
  })

  test('the harness reports no leak for a clean connector', async () => {
    const report = await runContractChecks({
      integration: 'slack', operation: 'list_channels', input: {}, auth: { type: 'oauth2', botToken: SECRET_SENTINEL }, hosts: ['slack.com'],
      authFailure: { status: 200, body: { ok: false, error: 'invalid_auth' } },
    })
    expect(report.checks.find(c => c.id === 'no_secret_leak')?.passed).toBe(true)
  })

  test('the harness fails a probe whose operation never reaches the provider', async () => {
    const report = await runContractChecks({ integration: 'github', operation: 'list_prs', input: {}, auth: { type: 'oauth2', accessToken: SECRET_SENTINEL }, hosts: ['api.github.com'] })
    expect(report.passed).toBe(false)
    expect(report.checks.find(c => c.id === 'reaches_provider')?.passed).toBe(false)
  })

  test('the harness flags credentials sent to an unexpected host', async () => {
    const report = await runContractChecks({ integration: 'github', operation: 'list_prs', input: { owner: 'octocat', repo: 'hello-world' }, auth: { type: 'oauth2', accessToken: SECRET_SENTINEL }, hosts: ['example.invalid'] })
    expect(report.checks.find(c => c.id === 'credential_host_allowlist')?.passed).toBe(false)
  })
})
