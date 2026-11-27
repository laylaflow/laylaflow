import { afterEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { listLeadFormsForCredential } from '@/services/lead-forms'

describe('Lead Ads form picker', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  it('lists the forms of the Page saved on the connection and never returns the token', async () => {
    let requested = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requested = String(input)
      return new Response(JSON.stringify({ data: [
        { id: '123456789', name: 'Free quote', status: 'ACTIVE' },
        { id: 'bad id', name: 'Broken' },
        { id: '987654321', status: 'ARCHIVED' },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch

    const result = await listLeadFormsForCredential({ access_token: 'page-token', page_id: '100200300', page_name: 'Shop' })
    expect(requested).toContain('/100200300/leadgen_forms')
    expect(result).toEqual({
      ok: true, pageId: '100200300', pageName: 'Shop',
      forms: [{ id: '123456789', name: 'Free quote', status: 'ACTIVE' }, { id: '987654321', name: 'Form 987654321', status: 'ARCHIVED' }],
    })
    expect(JSON.stringify(result)).not.toContain('page-token')
  })

  it('asks the person to reconnect when the connection has no Page, without calling Facebook', async () => {
    let calls = 0
    globalThis.fetch = (async () => { calls += 1; return new Response('{}') }) as unknown as typeof fetch
    const result = await listLeadFormsForCredential({ access_token: 'manual-token' })
    expect(result).toMatchObject({ ok: false, code: 'INVALID_INPUT' })
    expect(calls).toBe(0)
  })

  it('turns a Facebook failure into a safe message', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: 'Token xyz expired' } }), { status: 400 })) as unknown as typeof fetch
    const result = await listLeadFormsForCredential({ access_token: 'secret-xyz', page_id: '100200300' })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain('secret-xyz')
  })

  it('the route is org-scoped, limited to Lead Ads connections and uncached', () => {
    const route = readFileSync('src/app/api/v1/credentials/[id]/lead-forms/route.ts', 'utf8')
    expect(route).toContain('verifyOrgAccess(TABLES.credentials, params.id, ctx.orgId)')
    expect(route).toContain("'facebook_lead_ads'")
    expect(route).toContain('no-store')
  })
})
