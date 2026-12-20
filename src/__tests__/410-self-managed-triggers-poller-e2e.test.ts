import { afterEach, describe, expect, it } from 'bun:test'
import { decryptCredentialAsync } from '@/services/credential-vault'
import { jsonResponse, startPollerE2E } from './helpers/poller-e2e'

// Triggers whose connection holds the customer's OWN app credentials (no stored access token): the poller must
// exchange them for a token on every poll, save a rotated refresh token, and then run the real provider.
const NOW = '2026-12-19T12:00:00.000Z'
const SINCE = Date.parse('2026-12-19T10:00:00Z')
let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })
const stored = (r: ReturnType<typeof startPollerE2E>) => decryptCredentialAsync(String(r.credential().encrypted_data))

describe('self-managed-login triggers, through the real poller', () => {
  it('Xero: exchanges the refresh token, saves the rotated one, sends the tenant, one run per changed invoice', async () => {
    run = startPollerE2E({
      integration: 'xero', event: 'new_or_updated_invoice', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'xero_id', clientSecret: 'xero_secret', refresh_token: 'xrt-old', tenantId: 'ten-1' } },
      respond: url => url.startsWith('https://identity.xero.com/')
        ? jsonResponse({ access_token: 'xero_access', refresh_token: 'xrt-new', expires_in: 1800 })
        : jsonResponse({ Invoices: [{ InvoiceID: 'inv-1', InvoiceNumber: 'INV-1', Status: 'AUTHORISED', Total: 120, Contact: { ContactID: 'c1', Name: 'Ridgeway' }, UpdatedDateUTC: `/Date(${Date.parse('2026-12-19T11:00:00Z')}+0000)/` }] }),
    })
    await run.poll()
    const api = run.requests.find(r => r.url.startsWith('https://api.xero.com/'))!
    expect(api.headers.authorization).toBe('Bearer xero_access')
    expect(api.headers['xero-tenant-id']).toBe('ten-1')
    expect((await stored(run)).refresh_token).toBe('xrt-new')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'xero', data: { number: 'INV-1', status: 'AUTHORISED', total: 120, contactName: 'Ridgeway' } } })
    for (const secret of ['xero_access', 'xero_secret', 'xrt-new', 'xrt-old']) expect(JSON.stringify(run.started)).not.toContain(secret)
    expect(run.trigger().enabled).toBe(true)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Xero: a revoked refresh token switches the trigger off instead of retrying forever', async () => {
    run = startPollerE2E({
      integration: 'xero', event: 'new_or_updated_invoice', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'id', clientSecret: 'sec', refresh_token: 'dead', tenantId: 'ten-1' } },
      respond: () => jsonResponse({ error: 'invalid_grant' }, 400),
    })
    await run.poll()
    expect(run.started).toHaveLength(0)
    expect(run.trigger().enabled).toBe(false)
    expect(String(run.trigger().last_error)).not.toContain('dead')
  })

  it('QuickBooks: exchanges, saves the rotated refresh token, queries the company, one run per new invoice', async () => {
    run = startPollerE2E({
      integration: 'quickbooks', event: 'new_invoice', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'qb_id', clientSecret: 'qb_secret', refresh_token: 'qrt-old', realmId: '9130' } },
      respond: url => url.includes('oauth.platform.intuit.com')
        ? jsonResponse({ access_token: 'qb_access', refresh_token: 'qrt-new' })
        : jsonResponse({ QueryResponse: { Invoice: [{ Id: '145', DocNumber: '1037', TotalAmt: 362.07, Balance: 0, CurrencyRef: { value: 'USD' }, CustomerRef: { value: '1', name: 'Sonnenschein' }, MetaData: { CreateTime: '2026-12-19T11:00:00-08:00' } }] } }),
    })
    await run.poll()
    const api = run.requests.find(r => r.url.includes('/v3/company/9130/query'))!
    expect(api.headers.authorization).toBe('Bearer qb_access')
    expect((await stored(run)).refresh_token).toBe('qrt-new')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'quickbooks', eventId: '145' } })
    for (const secret of ['qb_access', 'qb_secret', 'qrt-new']) expect(JSON.stringify(run.started)).not.toContain(secret)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Zoom: Server-to-Server token for the account, lists users, baselines existing recordings, then fires only for a new one', async () => {
    let live = false
    const recording = (uuid: string, end: string) => ({ uuid, id: 8123456789, topic: `Call ${uuid}`, host_id: 'u1', start_time: '2026-12-19T09:00:00Z', duration: 30, recording_count: 1, share_url: 'https://zoom.us/rec/share/x', recording_files: [{ file_type: 'MP4', recording_end: end }] })
    run = startPollerE2E({
      integration: 'zoom', event: 'new_recording', cursor: null, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'z_id', clientSecret: 'z_secret', accountId: 'acc-1' } },
      respond: (url: string) => url.startsWith('https://zoom.us/oauth/token') ? jsonResponse({ access_token: 'zoom_access' })
        : new URL(url).pathname === '/v2/users' ? jsonResponse({ users: [{ id: 'u1', email: 'host@x.test' }] })
          : jsonResponse({ meetings: live ? [recording('old', '2026-12-19T09:30:00Z'), recording('new', '2026-12-19T11:30:00Z')] : [recording('old', '2026-12-19T09:30:00Z')] }),
    })
    await run.poll()
    expect(run.requests[0].url).toContain('grant_type=account_credentials')
    expect(run.requests[0].url).toContain('account_id=acc-1')
    expect(run.started).toHaveLength(0)
    expect(run.trigger().enabled).toBe(true)
    live = true
    await run.poll()
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'zoom', eventId: 'new', data: { topic: 'Call new', hostEmail: 'host@x.test' } } })
    for (const secret of ['zoom_access', 'z_secret']) expect(JSON.stringify(run.started)).not.toContain(secret)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Zoom: an app missing the recording scope is switched off with a message naming the scope', async () => {
    run = startPollerE2E({
      integration: 'zoom', event: 'new_recording', config: { userId: 'host@x.test' }, cursor: { seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'id', clientSecret: 'sec', accountId: 'acc-1' } },
      respond: url => url.startsWith('https://zoom.us/oauth/token') ? jsonResponse({ access_token: 'zoom_access' }) : jsonResponse({ code: 4711, message: 'Invalid access token, does not contain scopes:[recording:read:admin]' }, 401),
    })
    await run.poll()
    expect(run.started).toHaveLength(0)
    expect(String(run.trigger().last_error)).toContain('recording:read:admin')
  })

  it('Dropbox: baseline takes the folder cursor, then a changed file starts one run and the cursor moves on', async () => {
    let phase: 'baseline' | 'live' = 'baseline'
    run = startPollerE2E({
      integration: 'dropbox', event: 'new_or_updated_file', config: { path: '/Clients' }, cursor: null, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'd_id', clientSecret: 'd_secret', refresh_token: 'drt' } },
      respond: url => url.includes('/oauth2/token') ? jsonResponse({ access_token: 'dbx_access' })
        : url.endsWith('/get_latest_cursor') ? jsonResponse({ cursor: 'C0' })
          : jsonResponse({ entries: phase === 'live' ? [{ '.tag': 'file', id: 'id:a', name: 'inv.pdf', path_display: '/Clients/inv.pdf', rev: 'r1', size: 10, server_modified: '2026-12-19T11:00:00Z' }] : [], cursor: 'C1', has_more: false }),
    })
    await run.poll()
    expect(run.trigger().cursor).toEqual({ cursor: 'C0', seen: [] })
    expect(run.started).toHaveLength(0)
    phase = 'live'
    await run.poll()
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'dropbox', eventId: 'id:a:r1', data: { name: 'inv.pdf', pathDisplay: '/Clients/inv.pdf' } } })
    expect(run.trigger().cursor).toEqual({ cursor: 'C1', seen: [] })
    for (const secret of ['dbx_access', 'd_secret']) expect(JSON.stringify(run.started)).not.toContain(secret)
  })

  it('Google Forms: exchanges the refresh token and starts one run per new response', async () => {
    run = startPollerE2E({
      integration: 'google_forms', event: 'new_response', config: { formId: '1FAIpQLSe_abcdefghij' }, cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { clientId: 'g_id', clientSecret: 'g_secret', refresh_token: 'grt' } },
      respond: url => url.startsWith('https://oauth2.googleapis.com/token') ? jsonResponse({ access_token: 'g_access', expires_in: 3600 })
        : jsonResponse({ responses: [{ responseId: 'r1', createTime: '2026-12-19T11:00:00Z', lastSubmittedTime: '2026-12-19T11:00:00Z', answers: { q1: { textAnswers: { answers: [{ value: 'Ada' }] } } } }] }),
    })
    await run.poll()
    const api = run.requests.find(r => r.url.startsWith('https://forms.googleapis.com/'))!
    expect(api.headers.authorization).toBe('Bearer g_access')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'google_forms', eventId: 'r1', data: { answers: { q1: 'Ada' } } } })
    for (const secret of ['g_access', 'g_secret', 'grt']) expect(JSON.stringify(run.started)).not.toContain(secret)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })
})
