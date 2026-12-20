import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  dedupeDomains,
  mustUseSso,
  normalizeSsoDomain,
  registerSamlProvider,
  ssoDomainFromEmail,
  SsoRequiredError,
  startSsoSignIn,
  tokenAmrMethods,
  tokenProvesSso,
  type SsoDeps,
} from '@/lib/sso'
import { validateInput, UpdateOrgSchema } from '@/lib/validations'

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

// A fake GoTrue that records the request and answers from a script.
function fakeFetch(response: { status?: number; body?: unknown } = {}): { deps: SsoDeps; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const deps: SsoDeps = {
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init as RequestInit })
      return new Response(JSON.stringify(response.body ?? {}), { status: response.status ?? 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch,
    baseUrl: 'https://auth.example.test/auth/v1',
    adminKey: 'service-key',
    anonKey: 'anon-key',
  }
  return { deps, calls }
}

describe('what the access token proves', () => {
  test('a single-sign-on session is proven by an sso authentication method', () => {
    expect(tokenProvesSso(jwt({ amr: [{ method: 'sso/saml', timestamp: 1 }] }))).toBe(true)
    // GoTrue has spelled the method both ways across versions; both count.
    expect(tokenProvesSso(jwt({ amr: [{ method: 'sso:saml', timestamp: 1 }] }))).toBe(true)
    expect(tokenProvesSso(jwt({ amr: [{ method: 'sso:oauth', timestamp: 1 }] }))).toBe(true)
  })
  test('password, magic-link, social and two-factor sessions do not prove single sign-on', () => {
    for (const method of ['password', 'magiclink', 'oauth', 'otp', 'totp', 'email/signup', 'recovery', 'anonymous']) {
      expect(tokenProvesSso(jwt({ amr: [{ method, timestamp: 1 }] }))).toBe(false)
    }
  })
  test('any sso entry in the claim is enough, whatever else is there', () => {
    expect(tokenProvesSso(jwt({ amr: [{ method: 'password', timestamp: 1 }, { method: 'sso/saml', timestamp: 2 }] }))).toBe(true)
  })
  test('plain string entries are tolerated alongside the documented objects', () => {
    expect(tokenAmrMethods(jwt({ amr: ['password'] }))).toEqual(['password'])
    expect(tokenProvesSso(jwt({ amr: ['sso:saml'] }))).toBe(true)
  })
  test('a token without a readable method claim proves nothing', () => {
    expect(tokenAmrMethods(jwt({}))).toEqual([])
    expect(tokenAmrMethods(jwt({ amr: 'password' }))).toEqual([])
    expect(tokenAmrMethods(jwt({ amr: [{ method: 42 }] }))).toEqual([])
    expect(tokenAmrMethods('not-a-jwt')).toEqual([])
    expect(tokenAmrMethods('h.!@#.s')).toEqual([])
    expect(tokenProvesSso('')).toBe(false)
  })
})

describe('the organization rule', () => {
  test('an organization that does not require single sign-on never blocks anyone', () => {
    expect(mustUseSso(false, jwt({ amr: [{ method: 'password' }] }))).toBe(false)
    expect(mustUseSso(false, '')).toBe(false)
  })
  test('a proven single-sign-on session always passes', () => {
    expect(mustUseSso(true, jwt({ amr: [{ method: 'sso/saml' }] }))).toBe(false)
  })
  test('a password, magic-link or social token is refused while the requirement is on', () => {
    expect(mustUseSso(true, jwt({ amr: [{ method: 'password' }] }))).toBe(true)
    expect(mustUseSso(true, jwt({ amr: [{ method: 'magiclink' }] }))).toBe(true)
    expect(mustUseSso(true, jwt({ amr: [{ method: 'oauth' }] }))).toBe(true)
    expect(mustUseSso(true, jwt({ amr: [{ method: 'totp' }] }))).toBe(true)
  })
  test('a token whose methods cannot be read is refused too (fail closed)', () => {
    expect(mustUseSso(true, jwt({}))).toBe(true)
    expect(mustUseSso(true, 'garbage')).toBe(true)
    expect(mustUseSso(true, '')).toBe(true)
  })
})

describe('the error the client receives', () => {
  test('the single-sign-on refusal carries its own code and wording', () => {
    expect(new SsoRequiredError().code).toBe('SSO_REQUIRED')
    expect(new SsoRequiredError().message).toContain('single sign-on')
  })
})

describe('the email domain that picks the provider', () => {
  test('a normal work email answers its lowercase domain', () => {
    expect(ssoDomainFromEmail('Someone@Company.COM')).toBe('company.com')
    expect(ssoDomainFromEmail('  user@Team.Company.com  ')).toBe('team.company.com')
    expect(ssoDomainFromEmail('user@company.com\n')).toBe('company.com') // padding whitespace is trimmed, like every other address field
    expect(ssoDomainFromEmail('a@io')).toBe(null) // no dot, not routable
    expect(ssoDomainFromEmail('a@b.c')).toBe('b.c')
  })
  test('anything that is not an ordinary address answers null', () => {
    for (const bad of [null, undefined, 42, '', 'plain', '@company.com', 'user@', 'user@@company.com', 'user@com pany.com', 'user@company .com', 'a@'.padEnd(260, 'x'), 'user@münchen.com', 'user@-bad-.com', 'user@bad..com', 'user@company..com']) {
      expect(ssoDomainFromEmail(bad as string)).toBe(null)
    }
  })
  test('a bare domain is normalized with the same rules, and one with an @ is refused', () => {
    expect(normalizeSsoDomain('Company.com')).toBe('company.com')
    expect(normalizeSsoDomain(' b.com ')).toBe('b.com')
    expect(normalizeSsoDomain('company.com.')).toBe(null) // an empty trailing label is not a domain
    expect(normalizeSsoDomain('user@company.com')).toBe(null)
    expect(normalizeSsoDomain('nodot')).toBe(null)
    expect(normalizeSsoDomain(42)).toBe(null)
  })
  test('a domain list is deduplicated and cleaned; garbage entries are dropped', () => {
    expect(dedupeDomains(['A.com', 'a.com', ' b.com ', 'bad', '', 'x@@y'])).toEqual(['a.com', 'b.com'])
    expect(dedupeDomains('not-a-list')).toEqual([])
    expect(dedupeDomains(undefined)).toEqual([])
  })
})

describe('registering a provider', () => {
  test('a metadata URL goes to GoTrue with the type, the domains cleaned, and nothing else', async () => {
    const { deps, calls } = fakeFetch({ body: { sso_provider: { id: '11111111-2222-3333-4444-555555555555', saml: { idp_entity_id: 'https://idp/entity' } } } })
    const r = await registerSamlProvider({ metadataUrl: 'https://idp.example.com/metadata', domains: ['A.com', 'a.com', 'b.com'] }, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.providerId).toBe('11111111-2222-3333-4444-555555555555')
    expect(r.entityId).toBe('https://idp/entity')
    expect(r.domains).toEqual(['a.com', 'b.com'])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://auth.example.test/auth/v1/admin/sso/providers')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.type).toBe('saml')
    expect(body.metadata_url).toBe('https://idp.example.com/metadata')
    expect(body.metadata_xml).toBeUndefined()
    expect(body.domains).toEqual(['a.com', 'b.com'])
    expect(calls[0].init.headers).toMatchObject({ apikey: 'service-key', Authorization: 'Bearer service-key' })
  })
  test('a metadata XML is sent instead of a URL, and a bare answer without the wrapper still parses', async () => {
    const { deps, calls } = fakeFetch({ body: { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', idp_entity_id: 'urn:idp' } })
    const r = await registerSamlProvider({ metadataXml: '<EntityDescriptor/>', domains: ['company.com'] }, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.providerId).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    expect(r.entityId).toBe('urn:idp')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.metadata_xml).toBe('<EntityDescriptor/>')
    expect(body.metadata_url).toBeUndefined()
  })
  test('sending both or neither metadata source is refused without a call', async () => {
    const { deps, calls } = fakeFetch()
    expect((await registerSamlProvider({ metadataUrl: 'https://a/b', metadataXml: '<x/>', domains: ['a.com'] }, deps)).ok).toBe(false)
    expect((await registerSamlProvider({ domains: ['a.com'] }, deps)).ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
  test('a metadata URL must be https', async () => {
    const { deps, calls } = fakeFetch()
    const r = await registerSamlProvider({ metadataUrl: 'http://idp.example.com/metadata', domains: ['a.com'] }, deps)
    expect(r.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
  test('at least one valid domain, at most ten', async () => {
    const { deps, calls } = fakeFetch()
    expect((await registerSamlProvider({ metadataUrl: 'https://a/b', domains: [] }, deps)).ok).toBe(false)
    expect((await registerSamlProvider({ metadataUrl: 'https://a/b', domains: ['garbage'] }, deps)).ok).toBe(false)
    expect((await registerSamlProvider({ metadataUrl: 'https://a/b', domains: Array.from({ length: 11 }, (_, i) => `d${i}.com`) }, deps)).ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
  test('an answer without a provider id is a refusal, not a half-registered connection', async () => {
    const { deps } = fakeFetch({ body: { unexpected: true } })
    const r = await registerSamlProvider({ metadataUrl: 'https://a/b', domains: ['a.com'] }, deps)
    expect(r.ok).toBe(false)
  })
  test('GoTrue refusing (bad metadata, taken domain, no plan) reaches the caller as a message', async () => {
    const { deps } = fakeFetch({ status: 422, body: { msg: 'domain already claimed' } })
    const r = await registerSamlProvider({ metadataUrl: 'https://a/b', domains: ['a.com'] }, deps)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe('domain already claimed')
  })
  test('an authentication service that cannot be reached is a refusal, not a crash', async () => {
    const deps: SsoDeps = { fetchImpl: (async () => { throw new Error('down') }) as unknown as typeof fetch, baseUrl: 'https://auth.example.test/auth/v1', adminKey: 'k' }
    const r = await registerSamlProvider({ metadataUrl: 'https://a/b', domains: ['a.com'] }, deps)
    expect(r.ok).toBe(false)
  })
})

describe('starting a sign-in', () => {
  test('the email picks the domain and GoTrue answers with the provider URL', async () => {
    const { deps, calls } = fakeFetch({ body: { url: 'https://idp.example.com/sso?SAMLRequest=x' } })
    const r = await startSsoSignIn('Someone@Company.com', undefined, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.url).toBe('https://idp.example.com/sso?SAMLRequest=x')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.domain).toBe('company.com')
    expect(body.skip_http_redirect).toBe(true)
    expect(body.redirect_to).toBeUndefined()
  })
  test('the older redirect_url field is read too', async () => {
    const { deps } = fakeFetch({ body: { redirect_url: 'https://idp/x' } })
    const r = await startSsoSignIn('u@company.com', undefined, deps)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.url).toBe('https://idp/x')
  })
  test('a redirect target must stay on the app', async () => {
    const saved = process.env.NEXT_PUBLIC_APP_URL
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test'
    try {
      const { deps, calls } = fakeFetch({ body: { url: 'https://idp/x' } })
      expect((await startSsoSignIn('u@company.com', '/dashboard', deps)).ok).toBe(true)
      expect((await startSsoSignIn('u@company.com', 'https://app.example.test/auth/callback', deps)).ok).toBe(true)
      const evil = await startSsoSignIn('u@company.com', 'https://evil.example/steal', deps)
      expect(evil.ok).toBe(false)
      const sneaky = await startSsoSignIn('u@company.com', '//evil.example', deps)
      expect(sneaky.ok).toBe(false)
      expect(calls).toHaveLength(2)
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_APP_URL
      else process.env.NEXT_PUBLIC_APP_URL = saved
    }
  })
  test('an address that cannot be parsed never reaches GoTrue', async () => {
    const { deps, calls } = fakeFetch()
    const r = await startSsoSignIn('not-an-address', undefined, deps)
    expect(r.ok).toBe(false)
    expect(calls).toHaveLength(0)
  })
  test('a domain with no provider behind it is a refusal, not a crash', async () => {
    const { deps } = fakeFetch({ status: 404, body: { msg: 'SSO provider not found' } })
    const r = await startSsoSignIn('u@company.com', undefined, deps)
    expect(r.ok).toBe(false)
  })
})

describe('the organization setting', () => {
  test('the update schema accepts a boolean and nothing else for require_sso', () => {
    expect('error' in validateInput(UpdateOrgSchema, { require_sso: true })).toBe(false)
    expect('error' in validateInput(UpdateOrgSchema, { require_sso: false })).toBe(false)
    expect('error' in validateInput(UpdateOrgSchema, { require_sso: 'yes' })).toBe(true)
    expect('error' in validateInput(UpdateOrgSchema, { require_sso: 1 })).toBe(true)
    expect('error' in validateInput(UpdateOrgSchema, { require_mfa: true, require_sso: true })).toBe(false)
  })
})

describe('wiring', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261218130000_org_saml_sso.sql', import.meta.url), 'utf8')
  const apiHandler = readFileSync(new URL('../lib/api-handler.ts', import.meta.url), 'utf8')
  const orgRoute = readFileSync(new URL('../app/api/v1/organizations/[id]/route.ts', import.meta.url), 'utf8')
  const connectionsRoute = readFileSync(new URL('../app/api/v1/organizations/[id]/sso/connections/route.ts', import.meta.url), 'utf8')
  const startRoute = readFileSync(new URL('../app/api/v1/auth/sso/start/route.ts', import.meta.url), 'utf8')
  const profilePage = readFileSync(new URL('../components/settings/profile-page.tsx', import.meta.url), 'utf8')
  const ssoLogin = readFileSync(new URL('../components/auth/sso-login.tsx', import.meta.url), 'utf8')

  test('the migration adds the default-off flag and the connection table, sealed from clients', () => {
    expect(migration.toLowerCase()).toContain('add column if not exists require_sso boolean not null default false')
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS public.org_saml_connections')
    expect(migration).toContain('UNIQUE (org_id, provider_id)')
    expect(migration).toContain('ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('REVOKE ALL ON TABLE public.org_saml_connections FROM PUBLIC, anon, authenticated')
    expect(migration).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.org_saml_connections TO service_role')
    expect(migration).toContain("CHECK (status IN ('active', 'disabled'))")
  })
  test('every API call resolves the org requirement and blocks non-SSO tokens', () => {
    expect(apiHandler).toContain('organizations(require_mfa, require_sso)')
    expect(apiHandler).toContain('mustUseSso(orgRequireSso, token)')
    expect(apiHandler).toContain('new SsoRequiredError()')
    expect(apiHandler).toContain('code: authError.code')
  })
  test('the org lookup that gates routes exposes the flag to callers', () => {
    expect(apiHandler).toContain("[TABLES.organizations]: 'id, name, slug, plan, settings, require_mfa, require_sso, created_at, updated_at'")
  })
  test('enabling the requirement needs an active connection, and the lookup failing keeps it off', () => {
    expect(orgRoute).toContain('countActiveOrgSamlConnections(id)')
    expect(orgRoute).toContain('Register a working single sign-on connection before requiring it for the whole organization')
    expect(orgRoute).toContain('if (result.data.require_sso === true && existing.require_sso !== true)')
    expect(orgRoute).toContain('require_sso, created_at, updated_at')
  })
  test('only owners and admins manage connections, and the last one cannot be cut while the requirement is on', () => {
    expect(connectionsRoute).toContain("const MANAGERS = ['owner', 'admin']")
    expect(connectionsRoute).toContain('Turn off the single sign-on requirement before removing the last working connection')
    expect(connectionsRoute).toContain('deleteSamlProvider')
    expect(connectionsRoute).toContain("searchParams.get('connectionId')")
  })
  test('the public sign-in start is rate-limited and never forwards GoTrue errors', () => {
    expect(startRoute).toContain('checkRateLimit(`sso-start:${ip}`')
    expect(startRoute).toContain('Single sign-on is not available for this email address')
    expect(startRoute).toContain('startSsoSignIn')
  })
  test('the settings screen shows the SSO card next to the MFA one, and the login page can start the flow', () => {
    expect(profilePage).toContain("from '@/components/settings/org-sso-card'")
    expect(profilePage.indexOf('<OrgSsoCard />')).toBeGreaterThan(profilePage.indexOf('<OrgMfaCard />'))
    expect(profilePage.indexOf('<OrgSsoCard />')).toBeLessThan(profilePage.indexOf('<TwoFactorCard />'))
    expect(ssoLogin).toContain('/api/v1/auth/sso/start')
    expect(ssoLogin).toContain('Company sign-in')
  })
})
