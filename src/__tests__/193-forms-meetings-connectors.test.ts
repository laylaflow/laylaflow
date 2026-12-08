/**
 * Typeform, Google Forms, and Zoom connectors — forms and meetings trio
 * for the 150-template library.
 *
 * Typeform unlocks #73 (AI resume screener triggered by Typeform).
 * Google Forms unlocks #73 and #117 (alternate form provider).
 * Zoom unlocks #142 (Zoom/Meet call recording → action items) and
 * #122 (live cohort class link broadcaster).
 *
 * No real API call is made: globalThis.fetch is stubbed per-test.
 */
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import typeformConnector from '@/services/connectors/typeform'
import googleFormsConnector from '@/services/connectors/google-forms'
import zoomConnector from '@/services/connectors/zoom'
import { listConnectors, listOperations } from '@/services/connectors/registry'
import { loadIntegrationManifest } from '@/services/connector-sdk'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined }

function stubFetch(handler: (call: Call) => { status?: number; json: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const h = init.headers as Record<string, string>
      for (const [k, v] of Object.entries(h)) headers[k] = String(v)
    }
    const call: Call = {
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers,
      body: init?.body ? String(init.body) : undefined,
    }
    const result = handler(call)
    return new Response(JSON.stringify(result.json), { status: result.status ?? 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

function ctx(auth: Record<string, unknown> = {}): ConnectorContext {
  return { auth: { type: 'api_key', ...auth } } as ConnectorContext
}

// ─── Typeform ────────────────────────────────────────────────────────────

describe('typeform connector registration', () => {
  it('is registered under the key typeform', () => {
    const c = listConnectors().find(c => c.key === 'typeform')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Typeform')
  })

  it('exposes the 4 operations the templates need', () => {
    expect(listOperations('typeform').sort()).toEqual(['get_form', 'get_response', 'get_responses', 'list_forms'].sort())
  })

  it('connector-sdk manifest lists typeform with api_key auth', () => {
    const m = loadIntegrationManifest('typeform')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['api_key'])
    expect(m?.operations.length).toBe(4)
  })

  it('automation hub legacy catalog includes typeform under Forms', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'typeform',\s*name:'Typeform',\s*category:'Forms'/)
  })
})

describe('typeform connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_form sends a GET to /forms/<id> with the Bearer token', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { id: 'abc', title: 'Job application', fields: [] } } })
    const r = await typeformConnector.operations.get_form.execute(ctx({ apiKey: 'TF-XXX' }), { form_id: 'abc' })
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ id: 'abc', title: 'Job application', fields: [] })
    expect(captured[0]?.method).toBe('GET')
    expect(captured[0]?.url).toBe('https://api.typeform.com/forms/abc')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer TF-XXX')
  })

  it('list_forms clamps page_size to 200 and forwards search', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [{ id: 'a' }], total_items: 1, page_count: 1 } } })
    await typeformConnector.operations.list_forms.execute(ctx({ apiKey: 'TF-XXX' }), { page_size: 9999, search: 'job' })
    expect(captured[0]?.url).toContain('page_size=200')
    expect(captured[0]?.url).toContain('search=job')
  })

  it('get_responses clamps page_size to 1000 and forwards since/until/completed filters', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [{ token: 'r1' }], total_items: 1, page_count: 1 } } })
    await typeformConnector.operations.get_responses.execute(ctx({ apiKey: 'TF-XXX' }), {
      form_id: 'abc', page_size: 99999, since: '2026-11-01', until: '2026-11-30', completed: 'true',
    })
    expect(captured[0]?.url).toContain('forms/abc/responses')
    expect(captured[0]?.url).toContain('page_size=1000')
    expect(captured[0]?.url).toContain('since=2026-11-01')
    expect(captured[0]?.url).toContain('until=2026-11-30')
    expect(captured[0]?.url).toContain('completed=true')
  })

  it('get_response queries by token and returns the first item', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { items: [{ token: 'r1', answers: [] }] } } })
    const r = await typeformConnector.operations.get_response.execute(ctx({ apiKey: 'TF-XXX' }), { form_id: 'abc', response_id: 'r1' })
    expect(r.error).toBeUndefined()
    expect(r.data).toEqual({ token: 'r1', answers: [] })
    expect(captured[0]?.url).toContain('token=r1')
  })

  it('rejects when the access token is missing', async () => {
    const r = await typeformConnector.operations.get_form.execute(ctx(), { form_id: 'x' })
    expect(r.error).toBe('Typeform personal access token is required')
  })

  it('surfaces a Typeform API error with the upstream message', async () => {
    stubFetch(() => ({ status: 404, json: { message: 'FORM_NOT_FOUND' } }))
    const r = await typeformConnector.operations.get_form.execute(ctx({ apiKey: 'TF-XXX' }), { form_id: 'BAD' })
    expect(r.error).toBe('FORM_NOT_FOUND')
  })

  it('testConnection returns true on 200', async () => {
    stubFetch(() => ({ status: 200, json: { alias: 'me', email: 'ana@x.com' } }))
    expect(await typeformConnector.testConnection!(ctx({ apiKey: 'TF-XXX' }))).toBe(true)
  })

  it('testConnection returns false on 401', async () => {
    stubFetch(() => ({ status: 401, json: { message: 'Bad token' } }))
    expect(await typeformConnector.testConnection!(ctx({ apiKey: 'TF-bad' }))).toBe(false)
  })

  it('testConnection returns false without making the request when the token is missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const ok = await typeformConnector.testConnection!(ctx({}))
    expect(ok).toBe(false)
    expect(called).toBe(false)
  })
})

// ─── Google Forms ───────────────────────────────────────────────────────

describe('google_forms connector registration', () => {
  it('is registered under the key google_forms', () => {
    const c = listConnectors().find(c => c.key === 'google_forms')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Google Forms')
  })

  it('exposes the 3 operations the templates need', () => {
    expect(listOperations('google_forms').sort()).toEqual(['get_form', 'get_responses', 'list_forms'].sort())
  })

  it('connector-sdk manifest lists google_forms with oauth2 auth', () => {
    const m = loadIntegrationManifest('google_forms')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['oauth2'])
    expect(m?.operations.length).toBe(3)
  })

  it('automation hub legacy catalog includes google_forms under Forms', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'google_forms',\s*name:'Google Forms',\s*category:'Forms'/)
  })
})

describe('google_forms connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  it('get_form uses a stored access token directly (no refresh) and sends a GET to /v1/forms/<id>', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { formId: 'abc', info: { title: 'Job application' } } } })
    const r = await googleFormsConnector.operations.get_form.execute(ctx({ accessToken: 'GOOG-ACCESS' }), { form_id: 'abc' })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toBe('https://forms.googleapis.com/v1/forms/abc')
    expect(captured[0]?.headers['Authorization']).toBe('Bearer GOOG-ACCESS')
  })

  it('list_forms uses the Drive API to find form files and clamps page size to 100', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { files: [{ id: 'f1', name: 'Job application', modifiedTime: '2026-11-19T10:00:00Z' }] } } })
    const r = await googleFormsConnector.operations.list_forms.execute(ctx({ accessToken: 'GOOG-ACCESS' }), { page_size: 9999 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('https://www.googleapis.com/drive/v3/files')
    expect(captured[0]?.url).toContain('pageSize=100')
    // The Drive query parameter `q` filters by mimeType; URLSearchParams encodes
    // the single quotes and equals sign inside the value.
    expect(captured[0]?.url).toContain('q=')
    expect((r.data as Record<string, unknown>).forms).toEqual([{ id: 'f1', name: 'Job application', modifiedTime: '2026-11-19T10:00:00Z' }])
  })

  it('get_responses sends a GET to /v1/forms/<id>/responses with pageSize clamped to 5000', async () => {
    const captured: Call[] = []
    stubFetch(call => { captured.push(call); return { status: 200, json: { responses: [{ responseId: 'r1' }] } } })
    const r = await googleFormsConnector.operations.get_responses.execute(ctx({ accessToken: 'GOOG-ACCESS' }), { form_id: 'abc', page_size: 99999 })
    expect(r.error).toBeUndefined()
    expect(captured[0]?.url).toContain('https://forms.googleapis.com/v1/forms/abc/responses')
    expect(captured[0]?.url).toContain('pageSize=5000')
  })

  it('refreshes an access token using a refresh_token when present (uses GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET from env if credential lacks them)', async () => {
    const captured: Call[] = []
    // Set the env so the test is deterministic.
    const oldClientId = process.env.GOOGLE_CLIENT_ID
    const oldClientSecret = process.env.GOOGLE_CLIENT_SECRET
    process.env.GOOGLE_CLIENT_ID = 'GOOG-CLIENT'
    process.env.GOOGLE_CLIENT_SECRET = 'GOOG-SECRET'
    try {
      stubFetch(call => {
        captured.push(call)
        if (call.url.includes('oauth2.googleapis.com/token')) return { status: 200, json: { access_token: 'GOOG-FRESH', expires_in: 3600 } }
        return { status: 200, json: { formId: 'abc' } }
      })
      const r = await googleFormsConnector.operations.get_form.execute(ctx({ refreshToken: 'GOOG-REFRESH' }), { form_id: 'abc' })
      expect(r.error).toBeUndefined()
      // First call is the OAuth refresh.
      expect(captured[0]?.url).toBe('https://oauth2.googleapis.com/token')
      expect(captured[0]?.body).toContain('grant_type=refresh_token')
      expect(captured[0]?.body).toContain('refresh_token=GOOG-REFRESH')
      expect(captured[0]?.body).toContain('client_id=GOOG-CLIENT')
      expect(captured[0]?.body).toContain('client_secret=GOOG-SECRET')
      // Second call carries the fresh access token.
      expect(captured[1]?.headers['Authorization']).toBe('Bearer GOOG-FRESH')
    } finally {
      process.env.GOOGLE_CLIENT_ID = oldClientId
      process.env.GOOGLE_CLIENT_SECRET = oldClientSecret
    }
  })

  it('rejects when no access token or refresh token is present', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await googleFormsConnector.operations.get_form.execute(ctx({}), { form_id: 'x' })
    expect(r.error).toBe('Google Forms access token is required (store accessToken or refreshToken on the credential; refreshToken requires clientId/clientSecret too)')
    expect(called).toBe(false)
  })

  it('surfaces a Google API error from the {error: {message}} shape', async () => {
    stubFetch(() => ({ status: 403, json: { error: { message: 'Permission denied' } } }))
    const r = await googleFormsConnector.operations.get_form.execute(ctx({ accessToken: 'GOOG-ACCESS' }), { form_id: 'BAD' })
    expect(r.error).toBe('Permission denied')
  })
})

// ─── Zoom ───────────────────────────────────────────────────────────────

describe('zoom connector registration', () => {
  it('is registered under the key zoom', () => {
    const c = listConnectors().find(c => c.key === 'zoom')
    expect(c).toBeDefined()
    expect(c?.name).toBe('Zoom')
  })

  it('exposes the 5 operations the templates need', () => {
    expect(listOperations('zoom').sort()).toEqual(['create_meeting', 'get_meeting', 'get_user', 'list_meetings', 'list_recordings'].sort())
  })

  it('connector-sdk manifest lists zoom with oauth2 auth and 3 required OAuth inputFields', () => {
    const m = loadIntegrationManifest('zoom')
    expect(m).toBeDefined()
    expect(m?.authTypes).toEqual(['oauth2'])
    expect(m?.operations.length).toBe(5)
    expect(m?.inputFields.find(f => f.name === 'accountId')?.required).toBe(true)
    expect(m?.inputFields.find(f => f.name === 'clientId')?.required).toBe(true)
    expect(m?.inputFields.find(f => f.name === 'clientSecret')?.required).toBe(true)
  })

  it('automation hub legacy catalog includes zoom under Meetings', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/components/automation/automation-hub-page.tsx', 'utf8')).toMatch(/key:'zoom',\s*name:'Zoom',\s*category:'Meetings'/)
  })
})

describe('zoom connector OAuth2 Server-to-Server flow', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })

  const ZOOM_AUTH = { accountId: 'ZOOM-ACCT', clientId: 'ZOOM-CLIENT', clientSecret: 'ZOOM-SECRET' }

  it('exchanges Server-to-Server credentials for an access token on every call, then uses Bearer on the API call', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 200, json: { id: 'me', email: 'ana@x.com' } }
    })
    const r = await zoomConnector.operations.get_user.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), { user_id: 'me' })
    expect(r.error).toBeUndefined()
    // First call is the OAuth exchange.
    expect(captured[0]?.url).toContain('https://zoom.us/oauth/token')
    expect(captured[0]?.url).toContain('grant_type=account_credentials')
    expect(captured[0]?.url).toContain('account_id=ZOOM-ACCT')
    expect(captured[0]?.headers['Authorization']).toMatch(/^Basic /)
    // Second call carries the Bearer token.
    expect(captured[1]?.url).toBe('https://api.zoom.us/v2/users/me')
    expect(captured[1]?.headers['Authorization']).toBe('Bearer ZOOM-BEARER')
  })

  it('returns an error without making the API call when OAuth credentials are missing', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}', { status: 200 }) }) as unknown as typeof fetch
    const r = await zoomConnector.operations.get_user.execute(ctx({ type: 'oauth2' } as Record<string, unknown>), { user_id: 'me' })
    expect(r.error).toBe('Zoom Server-to-Server OAuth credentials are required (accountId, clientId, clientSecret — store them on the credential)')
    expect(called).toBe(false)
  })

  it('surfaces an OAuth failure with the upstream message', async () => {
    stubFetch(() => ({ status: 401, json: { message: 'Invalid client credentials' } }))
    const r = await zoomConnector.operations.get_user.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), { user_id: 'me' })
    expect(r.error).toBe('Invalid client credentials')
  })
})

describe('zoom connector operations', () => {
  beforeEach(() => { globalThis.fetch = originalFetch })
  const ZOOM_AUTH = { accountId: 'ZOOM-ACCT', clientId: 'ZOOM-CLIENT', clientSecret: 'ZOOM-SECRET' }

  it('create_meeting sends a POST to /users/<id>/meetings with topic, type, duration and settings', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 201, json: { id: 12345, join_url: 'https://zoom.us/j/12345' } }
    })
    const r = await zoomConnector.operations.create_meeting.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), {
      user_id: 'me', topic: 'Project kickoff', type: 2, start_time: '2026-11-20T10:00:00Z', duration: 60, timezone: 'Africa/Lagos', agenda: 'Plan the next sprint',
    })
    expect(r.error).toBeUndefined()
    expect(captured[1]?.method).toBe('POST')
    expect(captured[1]?.url).toBe('https://api.zoom.us/v2/users/me/meetings')
    const body = JSON.parse(captured[1]?.body || '{}')
    expect(body.topic).toBe('Project kickoff')
    expect(body.type).toBe(2)
    expect(body.duration).toBe(60)
    expect(body.timezone).toBe('Africa/Lagos')
    expect(body.start_time).toBe('2026-11-20T10:00:00Z')
    expect(body.agenda).toBe('Plan the next sprint')
    expect(body.settings.host_video).toBe(true)
    expect(body.settings.waiting_room).toBe(true)
  })

  it('create_meeting requires topic', async () => {
    stubFetch(() => ({ status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }))
    const r = await zoomConnector.operations.create_meeting.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), {})
    expect(r.error).toBe('topic (the meeting title) is required')
  })

  it('list_meetings clamps page_size to 300 and forwards the type filter', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 200, json: { meetings: [{ id: 1 }], total_records: 1 } }
    })
    await zoomConnector.operations.list_meetings.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), { user_id: 'me', page_size: 9999, type: 'upcoming' })
    expect(captured[1]?.url).toContain('page_size=300')
    expect(captured[1]?.url).toContain('type=upcoming')
  })

  it('list_recordings forwards from/to and clamps page_size to 300', async () => {
    const captured: Call[] = []
    stubFetch(call => {
      captured.push(call)
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 200, json: { meetings: [{ id: 1, recording_files: [] }], total_records: 1 } }
    })
    await zoomConnector.operations.list_recordings.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), {
      user_id: 'me', page_size: 9999, from: '2026-11-01', to: '2026-11-30',
    })
    expect(captured[1]?.url).toContain('page_size=300')
    expect(captured[1]?.url).toContain('from=2026-11-01')
    expect(captured[1]?.url).toContain('to=2026-11-30')
  })

  it('surfaces a Zoom API error with the upstream message', async () => {
    stubFetch(call => {
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 404, json: { message: 'Meeting not found' } }
    })
    const r = await zoomConnector.operations.get_meeting.execute(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>), { meeting_id: 'BAD' })
    expect(r.error).toBe('Meeting not found')
  })

  it('testConnection returns true on a valid OAuth exchange', async () => {
    stubFetch(call => {
      if (call.url.includes('zoom.us/oauth/token')) return { status: 200, json: { access_token: 'ZOOM-BEARER', expires_in: 3600 } }
      return { status: 200, json: { id: 'me' } }
    })
    expect(await zoomConnector.testConnection!(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>))).toBe(true)
  })

  it('testConnection returns false on an OAuth failure', async () => {
    stubFetch(() => ({ status: 401, json: { message: 'Invalid credentials' } }))
    expect(await zoomConnector.testConnection!(ctx({ ...ZOOM_AUTH, type: 'oauth2' } as Record<string, unknown>))).toBe(false)
  })
})
