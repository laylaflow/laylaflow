/**
 * External Secret Stores — pure-function unit tests for applyFieldMap.
 *
 * The provider resolvers (Vault / AWS / Doppler) issue real HTTP calls
 * through safeFetch and are exercised end-to-end by the e2e-smoke suite;
 * applyFieldMap is the only pure function in the service, so it gets a
 * dedicated unit test file here. Each test asserts a specific behavior
 * the execution engine depends on at resolve time.
 */

import { describe, expect, it } from 'bun:test'
import { applyFieldMap } from '@/services/external-secret-stores'

const SAMPLE_RESOLVED = {
  data: { token: 'tok_123', apiKey: 'sk_abc', secret: 's3cr3t', other: 'xyz' },
  provider: 'hashicorp_vault' as const,
  storeId: 'ess-1',
  secretPath: 'myapp/prod',
}

describe('applyFieldMap — identity map when no field map supplied', () => {
  it('returns the provider payload unchanged when fieldMap is undefined', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED)
    expect(out).toEqual({ token: 'tok_123', apiKey: 'sk_abc', secret: 's3cr3t', other: 'xyz' })
  })

  it('returns the provider payload unchanged when fieldMap is empty', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, {})
    expect(out).toEqual({ token: 'tok_123', apiKey: 'sk_abc', secret: 's3cr3t', other: 'xyz' })
  })
})

describe('applyFieldMap — explicit field map', () => {
  it('renames provider fields to LaylaFlow credential field names', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token', bearer: 'secret' })
    expect(out).toEqual({ apiKey: 'tok_123', bearer: 's3cr3t' })
  })

  it('drops fields the map names that are not in the provider payload', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token', missing: 'does_not_exist' })
    expect(out).toEqual({ apiKey: 'tok_123' })
    expect('missing' in out).toBe(false)
  })

  it('preserves the source value verbatim, no transformation', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token' })
    expect(out.apiKey).toBe('tok_123')
  })

  it('preserves object values when the source field is an object', () => {
    const resolved = {
      data: { config: { nested: { deep: 'value' } } },
      provider: 'hashicorp_vault' as const,
      storeId: 'ess-1',
      secretPath: 'p',
    }
    const out = applyFieldMap(resolved, { myConfig: 'config' })
    expect(out.myConfig).toEqual({ nested: { deep: 'value' } })
  })

  it('preserves array values when the source field is an array', () => {
    const resolved = {
      data: { scopes: ['read', 'write'] },
      provider: 'doppler' as const,
      storeId: 'ess-1',
      secretPath: 'p',
    }
    const out = applyFieldMap(resolved, { myScopes: 'scopes' })
    expect(out.myScopes).toEqual(['read', 'write'])
  })

  it('preserves empty-string values when the source field is empty (no silent drop)', () => {
    // The provider returned an empty value; the user gets exactly that.
    // The engine can branch on an empty credential field downstream —
    // silently dropping it would hide the provider's "I have nothing
    // here" signal. The output target IS set, just to ''.
    const resolved = {
      data: { token: '', apiKey: 'sk_abc' },
      provider: 'doppler' as const,
      storeId: 'ess-1',
      secretPath: 'p',
    }
    const out = applyFieldMap(resolved, { apiKey: 'token', other: 'apiKey' })
    expect(out).toEqual({ apiKey: '', other: 'sk_abc' })
    expect(out.apiKey).toBe('')
    expect('apiKey' in out).toBe(true)
  })

  it('handles numeric and boolean values in the provider payload', () => {
    const resolved = {
      data: { count: 42, enabled: true },
      provider: 'aws_secrets_manager' as const,
      storeId: 'ess-1',
      secretPath: 'p',
    }
    const out = applyFieldMap(resolved, { myCount: 'count', myFlag: 'enabled' })
    expect(out.myCount).toBe(42)
    expect(out.myFlag).toBe(true)
  })

  it('returns an empty object when no mapped source field exists in the payload', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { a: 'nope1', b: 'nope2' })
    expect(out).toEqual({})
  })

  it('does not mutate the input resolved.data', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token' })
    expect(out).not.toBe(SAMPLE_RESOLVED.data)
    // Original is untouched.
    expect(SAMPLE_RESOLVED.data.token).toBe('tok_123')
  })

  it('skips non-string source values in the map (defensive against malformed maps)', () => {
    // The route layer's zod schema rejects non-string values, but the
    // service should also defend in depth.
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token', broken: 123 as unknown as string })
    expect(out).toEqual({ apiKey: 'tok_123' })
  })

  it('skips empty-string source names in the map (defensive)', () => {
    const out = applyFieldMap(SAMPLE_RESOLVED, { apiKey: 'token', broken: '' })
    expect(out).toEqual({ apiKey: 'tok_123' })
  })
})
