import { afterEach, describe, expect, it } from 'bun:test'
import { jsonResponse, startPollerE2E } from './helpers/poller-e2e'

const NOW = '2026-12-19T12:00:00.000Z'
const SINCE = Date.parse('2026-12-19T10:00:00Z')
let run: ReturnType<typeof startPollerE2E> | null = null
afterEach(() => { run?.done(); run = null })

describe('CRM triggers, through the real poller', () => {
  it('Salesforce: queries the customer org URL saved on the credential, one run per new lead, none on re-poll', async () => {
    run = startPollerE2E({
      integration: 'salesforce', event: 'new_lead', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { access_token: 'sf_access', refresh_token: 'sf_refresh', instance_url: 'https://acme.my.salesforce.com', expires_at: Date.parse(NOW) + 3_600_000 } },
      respond: () => jsonResponse({ records: [{ Id: '00Q1', FirstName: 'Ada', LastName: 'Obi', Email: 'ada@x.test', Company: 'Acme', Status: 'Open', CreatedDate: '2026-12-19T11:00:00.000+0000' }] }),
    })
    await run.poll()
    expect(run.requests).toHaveLength(1)
    expect(run.requests[0].url.startsWith('https://acme.my.salesforce.com/services/data/')).toBe(true)
    expect(run.requests[0].headers.authorization).toBe('Bearer sf_access')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'salesforce', eventId: '00Q1', data: { email: 'ada@x.test', company: 'Acme' } } })
    for (const secret of ['sf_access', 'sf_refresh']) expect(JSON.stringify(run.started)).not.toContain(secret)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })

  it('Salesforce: a credential with no org URL is not polled and does not send the token anywhere', async () => {
    run = startPollerE2E({
      integration: 'salesforce', event: 'new_lead', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { access_token: 'sf_access', expires_at: Date.parse(NOW) + 3_600_000 } },
      respond: () => jsonResponse({}),
    })
    await run.poll()
    expect(run.requests).toHaveLength(0)
    expect(run.started).toHaveLength(0)
  })

  it('Zoho CRM: uses the credential region, only leads created after the cursor, none on re-poll', async () => {
    run = startPollerE2E({
      integration: 'zoho_crm', event: 'new_lead', cursor: { since: SINCE, seen: [] }, now: NOW,
      credential: { authType: 'oauth2', data: { access_token: 'zoho_access', refresh_token: 'zr', region: 'eu', expires_at: Date.parse(NOW) + 3_600_000 } },
      respond: () => jsonResponse({ data: [
        { id: '9001', First_Name: 'Ada', Last_Name: 'Obi', Email: 'ada@x.test', Company: 'Acme', Created_Time: '2026-12-19T11:30:00+00:00', Owner: { name: 'Sam' } },
        { id: '9000', Last_Name: 'Old', Created_Time: '2026-12-01T09:00:00+00:00' },
      ] }),
    })
    await run.poll()
    expect(run.requests[0].url.startsWith('https://www.zohoapis.eu/crm/v2/Leads')).toBe(true)
    expect(run.requests[0].headers.authorization).toBe('Zoho-oauthtoken zoho_access')
    expect(run.started).toHaveLength(1)
    expect(run.started[0]).toMatchObject({ triggerData: { integration: 'zoho_crm', eventId: '9001', data: { owner: 'Sam', company: 'Acme' } } })
    for (const secret of ['zoho_access', 'zr']) expect(JSON.stringify(run.started)).not.toContain(secret)
    await run.poll()
    expect(run.started).toHaveLength(1)
  })
})
