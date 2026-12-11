// SCIM 2.0 provisioning: protocol behaviour against an in-memory store that mirrors the database's member rules.
import { describe, expect, it } from 'bun:test'
import {
  handleScimRequest, generateScimToken, hashScimToken, parseFilter, parsePatchActive, parseActive, normalizeEmail, toScimUser,
  SCIM_TOKEN_PATTERN, SCIM_MAX_BODY_BYTES, type ScimMember, type ScimStore,
} from '@/services/scim'

const ORG = 'org-1'
const ADMIN = 'user-admin'
const BASE = 'https://app.test'
const issued = generateScimToken()

function member(over: Partial<ScimMember> & { id: string; email: string }): ScimMember {
  return { userId: `u-${over.id}`, role: 'member', status: 'active', displayName: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...over }
}

function makeStore(opts: { limit?: number; managerStillAdmin?: boolean; revoked?: boolean; rateOk?: boolean } = {}) {
  const members: ScimMember[] = [
    member({ id: 'm-owner', email: 'owner@acme.com', role: 'owner' }),
    member({ id: 'm-admin', email: 'admin@acme.com', role: 'admin', userId: ADMIN }),
    member({ id: 'm-ann', email: 'ann@acme.com', displayName: 'Ann Lee' }),
    member({ id: 'm-pending', email: 'pat@acme.com', status: 'invited', userId: null }),
  ]
  const calls: string[] = []
  const audits: string[] = []
  const store: ScimStore = {
    async findToken(hash) { return hash === issued.hash ? { id: 'tok-1', orgId: ORG, createdBy: ADMIN, revokedAt: opts.revoked ? '2026-12-02T00:00:00Z' : null } : null },
    async isManager() { return opts.managerStillAdmin !== false },
    async touchToken() { calls.push('touch') },
    async list(_o, { email, offset, limit }) {
      const all = email === undefined ? members : members.filter(m => m.email === email)
      return { members: all.slice(offset, offset + limit), total: all.length }
    },
    async get(_o, id) { return members.find(m => m.id === id) ?? null },
    async findByEmail(_o, email) { return members.find(m => m.email === email) ?? null },
    async invite(_o, _a, email) {
      calls.push(`invite:${email}`)
      if (opts.limit !== undefined && members.length >= opts.limit) throw new Error('Member limit reached')
      if (email === 'elsewhere@other.com') throw new Error('User already belongs to another organization')
      if (email === 'mailfail@acme.com') throw new Error('Invitation email could not be sent')
      const m = member({ id: `m-${members.length + 1}`, email, status: 'invited', userId: null })
      members.push(m)
      return m
    },
    async setStatus(_o, actor, userId, action) {
      calls.push(`${action}:${userId}`)
      const m = members.find(x => x.userId === userId)
      if (!m) throw new Error('Member not found')
      if (m.userId === actor) throw new Error('Cannot change your own status')
      m.status = action === 'suspend' ? 'suspended' : 'active'
    },
    async remove(_o, _a, m) { calls.push(`remove:${m.id}`); members.splice(members.findIndex(x => x.id === m.id), 1) },
    async audit(_o, _a, action, m) { audits.push(`${action}:${m.email}`) },
    async rateLimit() { return opts.rateOk !== false },
  }
  return { store, members, calls, audits }
}

async function call(store: ScimStore, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const url = new URL(`${BASE}/api/scim/v2/${path}`)
  const segs = url.pathname.replace('/api/scim/v2/', '').split('/').filter(Boolean).map(decodeURIComponent)
  const req = new Request(url, { method, headers: { Authorization: `Bearer ${issued.token}`, 'Content-Type': 'application/scim+json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
  const res = await handleScimRequest(req, segs, { store, baseUrl: BASE })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers }
}

describe('tokens', () => {
  it('are 256-bit, prefixed, stored as a digest, and match the accepted pattern', () => {
    expect(SCIM_TOKEN_PATTERN.test(issued.token)).toBe(true)
    expect(issued.hash).toBe(hashScimToken(issued.token))
    expect(issued.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(issued.token).not.toContain(issued.hash)
    expect(generateScimToken().token).not.toBe(issued.token)
  })
})

describe('authentication', () => {
  it('rejects missing, malformed, unknown, revoked tokens and a lapsed issuer with a SCIM 401', async () => {
    const { store } = makeStore()
    for (const headers of [{ Authorization: '' }, { Authorization: 'Bearer nope' }, { Authorization: `Bearer lf_scim_${'a'.repeat(43)}` }, { Authorization: `Bearer lf_live_${'a'.repeat(43)}` }]) {
      const r = await call(store, 'GET', 'Users', undefined, headers)
      expect(r.status).toBe(401)
      expect(r.json.schemas).toContain('urn:ietf:params:scim:api:messages:2.0:Error')
      expect(r.headers.get('www-authenticate')).toBe('Bearer')
    }
    expect((await call(makeStore({ revoked: true }).store, 'GET', 'Users')).status).toBe(401)
    expect((await call(makeStore({ managerStillAdmin: false }).store, 'GET', 'Users')).status).toBe(401)
  })
  it('rate limits per token and never touches data when limited', async () => {
    const { store, calls } = makeStore({ rateOk: false })
    const r = await call(store, 'GET', 'Users')
    expect(r.status).toBe(429)
    expect(r.headers.get('retry-after')).toBe('60')
    expect(calls).toEqual([])
  })
  it('answers 503, not 200 or 500, when the store is down', async () => {
    const { store } = makeStore()
    store.findToken = async () => { throw new Error('db down') }
    expect((await call(store, 'GET', 'Users')).status).toBe(503)
  })
})

describe('discovery', () => {
  it('describes what is supported honestly', async () => {
    const { store } = makeStore()
    const cfg = (await call(store, 'GET', 'ServiceProviderConfig')).json
    expect(cfg.patch.supported).toBe(true)
    expect(cfg.bulk.supported).toBe(false)
    expect(cfg.sort.supported).toBe(false)
    expect(cfg.authenticationSchemes[0].type).toBe('oauthbearertoken')
    expect((await call(store, 'GET', 'ResourceTypes')).json.Resources[0].endpoint).toBe('/Users')
    expect((await call(store, 'GET', 'Schemas')).json.Resources[0].id).toContain('User')
    expect((await call(store, 'GET', 'Groups')).status).toBe(404)
  })
})

describe('reading users', () => {
  it('lists with SCIM paging and the userName eq filter', async () => {
    const { store } = makeStore()
    const all = (await call(store, 'GET', 'Users')).json
    expect(all.totalResults).toBe(4)
    const page = (await call(store, 'GET', 'Users?startIndex=2&count=2')).json
    expect(page.startIndex).toBe(2)
    expect(page.itemsPerPage).toBe(2)
    expect(page.Resources[0].userName).toBe('admin@acme.com')
    const found = (await call(store, 'GET', `Users?filter=${encodeURIComponent('userName eq "ANN@acme.com"')}`)).json
    expect(found.totalResults).toBe(1)
    expect(found.Resources[0].displayName).toBe('Ann Lee')
    expect((await call(store, 'GET', `Users?filter=${encodeURIComponent('userName eq "nobody@acme.com"')}`)).json.totalResults).toBe(0)
  })
  it('refuses filters it cannot honour instead of silently returning everyone', async () => {
    const { store } = makeStore()
    const r = await call(store, 'GET', `Users?filter=${encodeURIComponent('userName co "a"')}`)
    expect(r.status).toBe(400)
    expect(r.json.scimType).toBe('invalidFilter')
  })
  it('caps page size and treats nonsense paging as defaults', async () => {
    const { store } = makeStore()
    expect((await call(store, 'GET', 'Users?count=100000')).json.itemsPerPage).toBe(4)
    expect((await call(store, 'GET', 'Users?startIndex=-5&count=abc')).json.startIndex).toBe(1)
    expect((await call(store, 'GET', 'Users?count=0')).json.itemsPerPage).toBe(0)
  })
  it('maps a member to a SCIM user, suspended means inactive', () => {
    const u = toScimUser(member({ id: 'm-x', email: 'x@y.com', status: 'suspended', displayName: 'X' }), BASE)
    expect(u.active).toBe(false)
    expect(u.emails[0]).toEqual({ value: 'x@y.com', primary: true })
    expect(u.meta.location).toBe(`${BASE}/api/scim/v2/Users/m-x`)
  })
  it('404 for an unknown user', async () => {
    expect((await call(makeStore().store, 'GET', 'Users/nope')).status).toBe(404)
  })
})

describe('creating users', () => {
  it('creates a plain member, lower-cases the address, audits it, and returns 201 with Location', async () => {
    const { store, members, audits } = makeStore()
    const r = await call(store, 'POST', 'Users', { schemas: [], userName: 'New.Person@Acme.com', active: true })
    expect(r.status).toBe(201)
    expect(r.json.userName).toBe('new.person@acme.com')
    expect(r.headers.get('location')).toContain('/api/scim/v2/Users/')
    expect(members.find(m => m.email === 'new.person@acme.com')?.role).toBe('member')
    expect(audits).toEqual(['created:new.person@acme.com'])
  })
  it('accepts the address from emails when userName is not an address', async () => {
    const r = await call(makeStore().store, 'POST', 'Users', { userName: 'newbie', emails: [{ value: 'newbie@acme.com', primary: true }] })
    expect(r.status).toBe(400)
    const ok = await call(makeStore().store, 'POST', 'Users', { emails: [{ value: 'newbie@acme.com', primary: true }] })
    expect(ok.status).toBe(201)
  })
  it('409 uniqueness for someone already in the organization, and never leaks other tenants', async () => {
    const { store } = makeStore()
    expect((await call(store, 'POST', 'Users', { userName: 'ann@acme.com' })).json.scimType).toBe('uniqueness')
    const other = await call(store, 'POST', 'Users', { userName: 'elsewhere@other.com' })
    expect(other.status).toBe(409)
    expect(other.json.detail).not.toContain('another organization')
  })
  it('reports the seat limit, invite failures, bad input and deactivated creation distinctly', async () => {
    expect((await call(makeStore({ limit: 4 }).store, 'POST', 'Users', { userName: 'late@acme.com' })).status).toBe(403)
    expect((await call(makeStore().store, 'POST', 'Users', { userName: 'mailfail@acme.com' })).status).toBe(502)
    expect((await call(makeStore().store, 'POST', 'Users', { userName: 'not an email' })).json.scimType).toBe('invalidValue')
    expect((await call(makeStore().store, 'POST', 'Users', { userName: 'zed@acme.com', active: 'False' })).status).toBe(400)
    expect((await call(makeStore().store, 'POST', 'Users', '{broken')).json.scimType).toBe('invalidSyntax')
  })
  it('refuses oversized bodies', async () => {
    const big = JSON.stringify({ userName: 'big@acme.com', pad: 'x'.repeat(SCIM_MAX_BODY_BYTES + 10) })
    expect((await call(makeStore().store, 'POST', 'Users', big)).status).toBe(413)
  })
})

describe('deactivating, reactivating and removing', () => {
  it('PATCH active false suspends (Okta form), true reactivates (Entra form with string and capitalised op)', async () => {
    const { store, members, audits } = makeStore()
    const off = await call(store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'replace', path: 'active', value: false }] })
    expect(off.status).toBe(200)
    expect(off.json.active).toBe(false)
    expect(members.find(m => m.id === 'm-ann')?.status).toBe('suspended')
    const on = await call(store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'Replace', value: { active: 'True' } }] })
    expect(on.json.active).toBe(true)
    expect(audits).toEqual(['suspended:ann@acme.com', 'reactivated:ann@acme.com'])
  })
  it('is idempotent: re-sending the same state changes nothing', async () => {
    const { store, calls } = makeStore()
    await call(store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'replace', path: 'active', value: true }] })
    expect(calls.filter(c => c.startsWith('suspend') || c.startsWith('reactivate'))).toEqual([])
  })
  it('PATCH with attributes we do not store is accepted and ignored', async () => {
    const r = await call(makeStore().store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'replace', path: 'name.givenName', value: 'Anna' }] })
    expect(r.status).toBe(200)
  })
  it('PUT replaces: omitted active means active, a changed userName is refused', async () => {
    const { store, members } = makeStore()
    members.find(m => m.id === 'm-ann')!.status = 'suspended'
    expect((await call(store, 'PUT', 'Users/m-ann', { userName: 'ann@acme.com' })).json.active).toBe(true)
    const r = await call(store, 'PUT', 'Users/m-ann', { userName: 'other@acme.com' })
    expect(r.status).toBe(400)
    expect(r.json.scimType).toBe('mutability')
  })
  it('withdrawing a pending invitation removes it instead of suspending a non-existent account', async () => {
    const { store, members, calls } = makeStore()
    const r = await call(store, 'PATCH', 'Users/m-pending', { Operations: [{ op: 'replace', path: 'active', value: false }] })
    expect(r.status).toBe(200)
    expect(r.json.active).toBe(false)
    expect(calls).toContain('remove:m-pending')
    expect(members.some(m => m.id === 'm-pending')).toBe(false)
  })
  it('DELETE removes a member with 204 and audits it', async () => {
    const { store, members, audits } = makeStore()
    const r = await call(store, 'DELETE', 'Users/m-ann')
    expect(r.status).toBe(204)
    expect(members.some(m => m.id === 'm-ann')).toBe(false)
    expect(audits).toEqual(['removed:ann@acme.com'])
  })
  it('bad PATCH bodies are 400', async () => {
    const { store } = makeStore()
    for (const body of [{}, { Operations: [] }, { Operations: [{ op: 'move', path: 'active' }] }, { Operations: [{ op: 'replace', path: 'active', value: 'maybe' }] }, { Operations: [{ op: 'remove', path: 'active' }] }]) {
      expect((await call(store, 'PATCH', 'Users/m-ann', body)).status).toBe(400)
    }
  })
})

describe('owners and admins are never changed through SCIM', () => {
  it('can be read, but deactivating or deleting them is refused and nothing changes', async () => {
    const { store, members, calls } = makeStore()
    expect((await call(store, 'GET', 'Users/m-owner')).json.userName).toBe('owner@acme.com')
    for (const id of ['m-owner', 'm-admin']) {
      const off = await call(store, 'PATCH', `Users/${id}`, { Operations: [{ op: 'replace', path: 'active', value: false }] })
      expect(off.status).toBe(403)
      expect(off.json.scimType).toBe('mutability')
      expect((await call(store, 'DELETE', `Users/${id}`)).status).toBe(403)
    }
    expect(members.find(m => m.id === 'm-owner')?.status).toBe('active')
    expect(calls.filter(c => /suspend|remove/.test(c))).toEqual([])
  })
  it('a provider cannot create an owner or admin: there is no role field to set', async () => {
    const { store, members } = makeStore()
    await call(store, 'POST', 'Users', { userName: 'sneaky@acme.com', roles: [{ value: 'owner' }], role: 'owner', 'urn:laylaflow:role': 'admin' })
    expect(members.find(m => m.email === 'sneaky@acme.com')?.role).toBe('member')
  })
})

describe('database rule violations', () => {
  it('turn into SCIM errors, not crashes or leaked internals', async () => {
    const { store } = makeStore()
    store.setStatus = async () => { throw new Error('relation "organization_members" does not exist') }
    const r = await call(store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'replace', path: 'active', value: false }] })
    expect(r.status).toBe(500)
    expect(JSON.stringify(r.json)).not.toContain('organization_members')
    store.setStatus = async () => { throw new Error('actor is not authorized') }
    expect((await call(store, 'PATCH', 'Users/m-ann', { Operations: [{ op: 'replace', path: 'active', value: false }] })).status).toBe(401)
  })
})

describe('helpers', () => {
  it('parse filters, booleans and emails strictly', () => {
    expect(parseFilter(null)).toEqual({ ok: true })
    expect(parseFilter('userName eq "A@b.co"')).toEqual({ ok: true, email: 'a@b.co' })
    expect(parseFilter('emails.value eq "a@b.co"')).toEqual({ ok: true, email: 'a@b.co' })
    expect(parseFilter('userName eq "a" or userName eq "b"').ok).toBe(false)
    expect(parseFilter('userName eq "x\\"y"').ok).toBe(false)
    expect(parseActive('FALSE')).toBe(false)
    expect(parseActive(1)).toBeUndefined()
    expect(normalizeEmail(' A@B.com ')).toBe('a@b.com')
    expect(normalizeEmail('a@b')).toBeNull()
    expect(normalizeEmail('x'.repeat(300) + '@b.com')).toBeNull()
    expect(parsePatchActive({ Operations: [{ op: 'replace', path: 'active', value: 'False' }] })).toEqual({ ok: true, active: false })
  })
})
