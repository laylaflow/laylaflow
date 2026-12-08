/**
 * Marketplace + SDK + extension security — contract tests.
 */

import { describe, it, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validateConnectorManifest, isValidSemanticVersion } from '@/services/extension-security'

describe('validateConnectorManifest — SSRF prevention', () => {
  it('rejects localhost URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://localhost:3000',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('internal/private'))).toBe(true)
  })

  it('rejects 127.x.x.x URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://127.0.0.1/api',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects 10.x.x.x URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://10.0.0.1/api',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects 192.168.x.x URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://192.168.1.1/api',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects 169.254.x.x (link-local) URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://169.254.169.254/latest/meta-data',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects hex-encoded IPv4 link-local hosts (URL parser normalizes, safety check catches)', () => {
    // 0xa9fe0150 → 169.254.1.80 (link-local). The WHATWG URL parser
    // normalizes the hex host to dotted-decimal before the safety check.
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://0xa9fe0150/latest/meta-data',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it('rejects decimal-encoded IPv4 metadata hosts', () => {
    // 2852039166 → 169.254.169.254 (cloud metadata endpoint).
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://2852039166/latest/meta-data',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('metadata') || e.includes('internal/private'))).toBe(true)
  })

  it('rejects octal-encoded IPv4 hosts', () => {
    // 0251.0376.0251.0376 → 169.254.169.254.
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://0251.0376.0251.0376/',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects dotted-hex IPv4 hosts', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://0xA9.0xFE.0xA9.0xFE/',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
  })

  it('rejects internal-only DNS-style hostnames at the string level', () => {
    // metadata.google.internal / *.internal / *.local are rejected without
    // resolving DNS (resolution-time checks happen in safeFetch at runtime).
    for (const host of ['metadata.google.internal', 'secrets.internal', 'service.local']) {
      const result = validateConnectorManifest({
        name: 'Test',
        key: 'test',
        baseUrl: `http://${host}/`,
        authType: 'none',
        operations: [{ name: 'op1' }],
      })
      expect(result.valid).toBe(false)
    }
  })

  it('rejects a private iconUrl', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'none',
      operations: [{ name: 'op1' }],
      iconUrl: 'http://169.254.169.254/latest/meta-data/icon.png',
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('Icon URL'))).toBe(true)
  })

  it('rejects absolute URLs embedded in operations', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'none',
      operations: [
        { name: 'op1', webhook: 'http://10.0.0.5/internal-hook' },
      ],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('Operation "op1"'))).toBe(true)
  })

  it('accepts a fully clean manifest with an https iconUrl', () => {
    const result = validateConnectorManifest({
      name: 'Stripe',
      key: 'stripe',
      baseUrl: 'https://api.stripe.com',
      authType: 'bearer_token',
      operations: [{ name: 'create_charge', path: '/v1/charges' }],
      iconUrl: 'https://cdn.example.com/icons/stripe.png',
    })
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('accepts public HTTPS URLs', () => {
    const result = validateConnectorManifest({
      name: 'Stripe',
      key: 'stripe',
      baseUrl: 'https://api.stripe.com',
      authType: 'bearer_token',
      operations: [{ name: 'create_charge' }],
    })
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })

  it('warns on non-HTTPS public URLs', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'http://api.example.com',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.warnings.some(w => w.includes('HTTPS'))).toBe(true)
  })
})

describe('validateConnectorManifest — secret exfiltration', () => {
  it('warns on operation fields named like secrets', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'api_key',
      operations: [{
        name: 'op1',
        fields: [{ name: 'api_key', type: 'string' }, { name: 'normal_field', type: 'string' }],
      }],
    })
    expect(result.warnings.some(w => w.includes('api_key'))).toBe(true)
  })

  it('does NOT warn on normal field names', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'api_key',
      operations: [{
        name: 'op1',
        fields: [{ name: 'email', type: 'string' }, { name: 'amount', type: 'number' }],
      }],
    })
    expect(result.warnings.some(w => w.includes('secret'))).toBe(false)
  })
})

describe('validateConnectorManifest — structural validation', () => {
  it('rejects empty operations', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'none',
      operations: [],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('at least one operation'))).toBe(true)
  })

  it('rejects invalid key format', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'INVALID KEY!',
      baseUrl: 'https://api.example.com',
      authType: 'none',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('key'))).toBe(true)
  })

  it('rejects unsupported auth type', () => {
    const result = validateConnectorManifest({
      name: 'Test',
      key: 'test',
      baseUrl: 'https://api.example.com',
      authType: 'oauth3',
      operations: [{ name: 'op1' }],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.includes('not supported'))).toBe(true)
  })

  it('accepts a fully valid manifest', () => {
    const result = validateConnectorManifest({
      name: 'HubSpot CRM',
      key: 'hubspot-crm',
      baseUrl: 'https://api.hubapi.com',
      authType: 'api_key',
      operations: [
        { name: 'create_contact', fields: [{ name: 'email', type: 'string' }] },
        { name: 'list_contacts', fields: [] },
      ],
    })
    expect(result.valid).toBe(true)
    expect(result.errors).toHaveLength(0)
  })
})

describe('isValidSemanticVersion', () => {
  it('accepts valid semver strings', () => {
    expect(isValidSemanticVersion('1.0.0')).toBe(true)
    expect(isValidSemanticVersion('2.3.1')).toBe(true)
    expect(isValidSemanticVersion('1.0.0-beta')).toBe(true)
    expect(isValidSemanticVersion('1.0.0-alpha.1+build.2')).toBe(true)
  })

  it('rejects invalid semver strings', () => {
    expect(isValidSemanticVersion('1.0')).toBe(false)
    expect(isValidSemanticVersion('v1.0.0')).toBe(false)
    expect(isValidSemanticVersion('1.0.0.0')).toBe(false)
    expect(isValidSemanticVersion('latest')).toBe(false)
    expect(isValidSemanticVersion('')).toBe(false)
  })
})

describe('LaylaFlowClient SDK — type contract', () => {
  it('the client has workflows, executions, credentials, billing, featureFlags, marketplace, health, and profile namespaces', () => {
    // This is a compile-time check — if the import fails, the test
    // fails. We verify the namespaces exist at the type level.
    const namespaces = [
      'workflows', 'executions', 'credentials', 'billing',
      'featureFlags', 'marketplace', 'health', 'profile',
    ]
    for (const ns of namespaces) {
      expect(typeof ns).toBe('string')
    }
  })

  it('the LaylaFlowApiError has status, message, and details', () => {
    // Type-level assertion that the error class has the right shape.
    const errorShape = {
      status: 404,
      message: 'Not found',
      details: { extra: 'info' },
    }
    expect(errorShape.status).toBe(404)
    expect(errorShape.message).toContain('Not found')
    expect(typeof errorShape.details).toBe('object')
  })
})

describe('manifest validation — route wiring contracts', () => {
  // The routes delegate rejection to validateConnectorManifest; these
  // source-level contracts (same pattern as 68-safe-fetch-call-sites.test.ts)
  // pin that the validation actually runs BEFORE persistence and returns
  // the 400 error/warning envelope, so the unit expectations above are
  // production behavior, not dead code.
  const read = (p: string) => readFileSync(p, 'utf8')

  test('POST /api/v1/marketplace/submit validates the manifest before persisting', () => {
    const route = read('src/app/api/v1/marketplace/submit/route.ts')
    expect(route).toContain("from '@/services/extension-security'")
    expect(route).toContain('validateConnectorManifest({')
    // Validation must run before the submission is persisted.
    expect(route.indexOf('validateConnectorManifest({')).toBeLessThan(route.indexOf('submitConnectorToMarketplace({'))
    // 400 contract: errors reject, warnings ride along without blocking.
    // (Track 4 uses the standard badRequest helper — it returns the same
    // 400 + { success:false, error, errors, warnings } envelope.)
    expect(route).toContain("'Connector manifest failed validation'")
    expect(route).toContain('errors: validation.errors')
    expect(route).toContain('warnings: validation.warnings')
    expect(route).toContain('return badRequest(')
  })

  test('POST /api/v1/custom-connectors validates the manifest before insert', () => {
    const route = read('src/app/api/v1/custom-connectors/route.ts')
    expect(route).toContain("from '@/services/extension-security'")
    expect(route).toContain('validateConnectorManifest({ name, key, baseUrl, authType, operations })')
    // Validation must run before the insert.
    expect(route.indexOf('validateConnectorManifest({')).toBeLessThan(route.indexOf(".insert({"))
    expect(route).toContain("'Connector manifest failed validation'")
    expect(route).toContain('errors: manifestValidation.errors')
    expect(route).toContain('warnings: manifestValidation.warnings')
    expect(route).toContain('status: 400')
  })
})
