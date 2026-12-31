import { afterEach, describe, expect, it } from 'bun:test'
import { quickbooksApiBase } from '@/services/connectors/quickbooks'
import { jsonResponse, startPollerE2E } from './helpers/poller-e2e'

let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })

describe('QuickBooks sandbox environment', () => {
  it('defaults to production and only switches on an explicit sandbox setting', () => {
    const base = (environment?: unknown) => quickbooksApiBase({ auth: { environment } } as never)
    expect(base()).toBe('https://quickbooks.api.intuit.com')
    expect(base('production')).toBe('https://quickbooks.api.intuit.com')
    expect(base('https://evil.example')).toBe('https://quickbooks.api.intuit.com')
    expect(base(' Sandbox ')).toBe('https://sandbox-quickbooks.api.intuit.com')
  })

  it.each([['sandbox', 'https://sandbox-quickbooks.api.intuit.com'], [undefined, 'https://quickbooks.api.intuit.com']])('the trigger polls the %s address through the real poller', async (environment, host) => {
    const now = '2026-12-19T12:00:00.000Z'
    run = startPollerE2E({
      integration: 'quickbooks', event: 'new_invoice', cursor: { since: Date.parse('2026-12-19T10:00:00Z'), seen: [] }, now,
      credential: { authType: 'oauth2', data: { clientId: 'id', clientSecret: 'sec', refresh_token: 'rt', realmId: '9130', ...(environment ? { environment } : {}) } },
      respond: url => url.includes('oauth.platform.intuit.com') ? jsonResponse({ access_token: 'qb', refresh_token: 'rt2' }) : jsonResponse({ QueryResponse: { Invoice: [{ Id: '1', DocNumber: '1', TotalAmt: 1, MetaData: { CreateTime: '2026-12-19T11:00:00-08:00' } }] } }),
    })
    await run.poll()
    expect(run.requests.find(r => r.url.includes('/query'))!.url.startsWith(`${host}/v3/company/9130/query`)).toBe(true)
    expect(run.started).toHaveLength(1)
  })
})
