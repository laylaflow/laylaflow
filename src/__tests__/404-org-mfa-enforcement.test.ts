import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { invalidateMfaCache, MfaRequiredError, mustEnrollForOrg } from '@/lib/mfa'
import { validateInput, UpdateOrgSchema } from '@/lib/validations'

// The org rule reuses the same factor lookup as the personal rule, mocked the same way as test 181.
const admin = (supabaseAdmin.auth as unknown as { admin: { mfa: { listFactors: unknown } } }).admin
const savedList = admin.mfa.listFactors
let factors: Array<{ id: string; status: string; factor_type?: string }> = []

beforeAll(() => { admin.mfa.listFactors = async () => ({ data: { factors }, error: null }) })
afterEach(() => { factors = []; invalidateMfaCache() })
afterAll(() => { admin.mfa.listFactors = savedList; invalidateMfaCache() })

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const aal1 = jwt({ aal: 'aal1', sub: 'u1' })
const aal2 = jwt({ aal: 'aal2', sub: 'u1' })
const noAal = jwt({ sub: 'u1' })

describe('the org two-factor rule', () => {
  beforeEach(() => { invalidateMfaCache() })

  test('an organization that does not require two-factor never blocks anyone', async () => {
    expect(await mustEnrollForOrg(false, 'u1', aal1)).toBe(false)
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]; invalidateMfaCache()
    expect(await mustEnrollForOrg(false, 'u1', aal1)).toBe(false)
  })
  test('a proven second step always passes, even when the org requires two-factor', async () => {
    expect(await mustEnrollForOrg(true, 'u1', aal2)).toBe(false)
  })
  test('a member with no verified factor and only a password token is blocked until they enroll', async () => {
    expect(await mustEnrollForOrg(true, 'u1', aal1)).toBe(true)
  })
  test('a member who has enrolled is instead sent through the second step, not to enrollment', async () => {
    factors = [{ id: 'f1', status: 'verified', factor_type: 'totp' }]; invalidateMfaCache()
    expect(await mustEnrollForOrg(true, 'u1', aal1)).toBe(false)
  })
  test('an unfinished enrolment does not count, so the member stays on the enrollment path', async () => {
    factors = [{ id: 'f1', status: 'unverified', factor_type: 'totp' }]; invalidateMfaCache()
    expect(await mustEnrollForOrg(true, 'u1', aal1)).toBe(true)
  })
  test('a token that proves no assurance level cannot pass the org rule either', async () => {
    expect(await mustEnrollForOrg(true, 'u1', noAal)).toBe(true)
  })
  test('if Supabase cannot answer, the org rule fails closed', async () => {
    admin.mfa.listFactors = async () => ({ data: null, error: new Error('down') })
    await expect(mustEnrollForOrg(true, 'u1', aal1)).rejects.toThrow()
    admin.mfa.listFactors = async () => ({ data: { factors }, error: null })
  })
})

describe('the error the client receives', () => {
  test('the plain step-up error keeps its code; the enrollment error says enrollment', () => {
    expect(new MfaRequiredError().code).toBe('MFA_REQUIRED')
    expect(new MfaRequiredError('MFA_ENROLLMENT_REQUIRED').code).toBe('MFA_ENROLLMENT_REQUIRED')
    expect(new MfaRequiredError('MFA_ENROLLMENT_REQUIRED').message).toBe('Two-factor sign-in required')
  })
})

describe('the organization setting', () => {
  test('the update schema accepts a boolean and nothing else for require_mfa', () => {
    expect('error' in validateInput(UpdateOrgSchema, { require_mfa: true })).toBe(false)
    expect('error' in validateInput(UpdateOrgSchema, { require_mfa: false })).toBe(false)
    expect('error' in validateInput(UpdateOrgSchema, { require_mfa: 'yes' })).toBe(true)
    expect('error' in validateInput(UpdateOrgSchema, { require_mfa: 1 })).toBe(true)
  })
})

describe('wiring', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261218120000_org_require_mfa.sql', import.meta.url), 'utf8')
  const apiHandler = readFileSync(new URL('../lib/api-handler.ts', import.meta.url), 'utf8')
  const orgRoute = readFileSync(new URL('../app/api/v1/organizations/[id]/route.ts', import.meta.url), 'utf8')
  const profilePage = readFileSync(new URL('../components/settings/profile-page.tsx', import.meta.url), 'utf8')

  test('the migration adds a default-off flag organizations keep themselves', () => {
    expect(migration).toContain('add column if not exists require_mfa boolean not null default false')
    expect(migration).toContain('comment on column public.organizations.require_mfa')
  })
  test('every API call resolves the org requirement and blocks unenrolled members', () => {
    expect(apiHandler).toContain('organizations(require_mfa, require_sso)')
    expect(apiHandler).toContain('mustEnrollForOrg(orgRequireMfa, userId, token)')
    expect(apiHandler).toContain("new MfaRequiredError('MFA_ENROLLMENT_REQUIRED')")
    expect(apiHandler).toContain('code: authError.code')
  })
  test('the org lookup that gates routes exposes the flag to callers', () => {
    expect(apiHandler).toContain("[TABLES.organizations]: 'id, name, slug, plan, settings, require_mfa, require_sso, created_at, updated_at'")
  })
  test('only owners and admins can flip the flag, and enabling requires the actor to have two-factor of their own', () => {
    expect(orgRoute).toContain("if (!['owner', 'admin'].includes(ctx.role))")
    expect(orgRoute).toContain('verifiedFactorIds(ctx.userId)')
    expect(orgRoute).toContain('Enroll in two-factor sign-in for your own account before requiring it for the whole organization')
    expect(orgRoute).toContain("if (result.data.require_mfa === true && existing.require_mfa !== true)")
  })
  test('the settings screen shows the org card next to the personal one', () => {
    expect(profilePage).toContain("from '@/components/settings/org-mfa-card'")
    expect(profilePage.indexOf('<OrgMfaCard />')).toBeGreaterThan(0)
    expect(profilePage.indexOf('<OrgMfaCard />')).toBeLessThan(profilePage.indexOf('<TwoFactorCard />'))
  })
})
