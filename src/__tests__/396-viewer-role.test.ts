import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { viewerWriteBlocked } from '@/lib/viewer-role'

describe('view-only role: central write block', () => {
  it('never blocks other roles', () => {
    for (const role of ['owner', 'admin', 'member']) {
      expect(viewerWriteBlocked(role, 'POST', '/api/v1/workflows')).toBe(false)
      expect(viewerWriteBlocked(role, 'DELETE', '/api/v1/credentials/x')).toBe(false)
    }
  })

  it('lets a viewer read', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(viewerWriteBlocked('viewer', method, '/api/v1/workflows')).toBe(false)
    }
  })

  it('blocks every kind of change for a viewer', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(viewerWriteBlocked('viewer', method, '/api/v1/workflows')).toBe(true)
      expect(viewerWriteBlocked('viewer', method, '/api/v1/workflows/wf-1/run')).toBe(true)
      expect(viewerWriteBlocked('viewer', method, '/api/v1/organizations/members')).toBe(true)
      expect(viewerWriteBlocked('viewer', method, '/api/v1/billing/stripe/initiate')).toBe(true)
    }
  })

  it('keeps a viewer own-account actions (password, profile, two-factor, sign-out)', () => {
    expect(viewerWriteBlocked('viewer', 'POST', '/api/v1/profile/mfa')).toBe(false)
    expect(viewerWriteBlocked('viewer', 'PATCH', '/api/v1/profile')).toBe(false)
    expect(viewerWriteBlocked('viewer', 'POST', '/api/v1/auth/password')).toBe(false)
    expect(viewerWriteBlocked('viewer', 'POST', '/api/auth')).toBe(false)
  })

  it('does not treat look-alike paths as own-account paths', () => {
    expect(viewerWriteBlocked('viewer', 'POST', '/api/v1/profiles')).toBe(true)
    expect(viewerWriteBlocked('viewer', 'POST', '/api/v1/profile-export')).toBe(true)
    expect(viewerWriteBlocked('viewer', 'POST', '/api/authority')).toBe(true)
    expect(viewerWriteBlocked('viewer', 'POST', '/api/v1/authorize')).toBe(true)
  })

  it('an unknown or missing role is never treated as a viewer exemption', () => {
    expect(viewerWriteBlocked('', 'POST', '/api/v1/workflows')).toBe(false)
  })
})

describe('view-only role: assignment', () => {
  it('can be invited and assigned, and unknown roles are still refused', () => {
    const src = readFileSync('src/lib/validations.ts', 'utf8')
    expect(src).toContain("role: z.enum(['admin', 'member', 'viewer']),")
    expect(src).toContain("role: z.enum(['admin', 'member', 'owner', 'viewer']),")
    expect(src).not.toContain("z.enum(['admin', 'member', 'owner', 'viewer', ")
  })
  it('createHandlers applies the rule after sign-in and before any handler runs', () => {
    const src = readFileSync('src/lib/api-handler.ts', 'utf8')
    const rule = src.indexOf('viewerWriteBlocked(authCtx.role')
    expect(rule).toBeGreaterThan(src.indexOf('extractAuthContext(req)'))
    expect(rule).toBeLessThan(src.indexOf('await handler('))
  })
  it('the migration extends both role constraints and all three membership functions', () => {
    const sql = readFileSync('supabase/migrations/20261212020000_viewer_role.sql', 'utf8')
    expect(sql).toContain("organization_members_role_check")
    expect(sql).toContain("profiles_role_check")
    for (const fn of ['update_organization_member_role', 'activate_existing_organization_member', 'create_organization_invitation']) expect(sql).toContain(fn)
    expect(sql).toContain("'viewer'")
  })
  it('SCIM still only manages plain members, never viewers', () => {
    expect(readFileSync('src/services/scim.ts', 'utf8')).toContain("if (member.role !== 'member') return scimError(403")
  })
})

describe('view-only role: what the person sees', () => {
  it('the app shell shows a banner to viewers only', () => {
    const banner = readFileSync('src/components/layout/view-only-banner.tsx', 'utf8')
    expect(banner).toContain("role !== 'viewer'")
    expect(banner).toContain('data-testid="view-only-banner"')
    expect(readFileSync('src/components/layout/app-shell.tsx', 'utf8')).toContain('<ViewOnlyBanner />')
  })
})

describe('what a viewer is shown', () => {
  it('does not get the New Workflow button in the header', () => {
    const header = readFileSync('src/components/layout/header.tsx', 'utf8')
    expect(header).toContain("user?.role !== 'viewer' && (")
    expect(header.indexOf("user?.role !== 'viewer' && (")).toBeLessThan(header.indexOf('New Workflow\n'))
  })
  it('gets the banner through the translation catalog in every language', () => {
    expect(readFileSync('src/components/layout/view-only-banner.tsx', 'utf8')).toContain("t('viewOnly.banner')")
    for (const l of ['en', 'fr', 'es', 'pt', 'ar', 'sw']) expect(readFileSync(`src/lib/i18n/messages/${l}.ts`, 'utf8')).toContain("'viewOnly.banner'")
  })
})
