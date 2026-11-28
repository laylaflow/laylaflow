import { describe, expect, test } from 'bun:test'
import { pickUniqueProviderKeys } from '@/services/ai-fallback-credentials'
import { planModelRoute, type AiModelPolicy } from '@/services/ai-routing'

const row = (integration_id: string, key: string, extra: Record<string, unknown> = {}) => ({
  integration_id, auth_type: 'api_key', is_valid: true, encrypted_data: `enc:${key}`, ...extra,
})
const decrypt = (e: string) => ({ api_key: e.replace('enc:', '') })

describe('stored provider keys for cross-provider fallback', () => {
  test('uses the single valid api key for a provider', () => {
    const keys = pickUniqueProviderKeys([row('anthropic', 'sk-a')], decrypt)
    expect(keys.get('anthropic')).toBe('sk-a')
    expect(keys.has('openai')).toBe(false)
  })

  test('several different keys for one provider mean no usable key', () => {
    const keys = pickUniqueProviderKeys([row('openai', 'k1'), row('openai', 'k2')], decrypt)
    expect(keys.has('openai')).toBe(false)
  })

  test('the same key stored twice is still one key', () => {
    const keys = pickUniqueProviderKeys([row('openai', 'k1'), row('openai', 'k1')], decrypt)
    expect(keys.get('openai')).toBe('k1')
  })

  test('ignores invalid, non api-key, empty, unknown and excluded rows', () => {
    const keys = pickUniqueProviderKeys([
      row('openai', 'x', { is_valid: false }),
      row('openai', 'x', { auth_type: 'oauth2' }),
      row('anthropic', ''),
      row('slack', 'x'),
      row('anthropic', 'sk-a'),
    ], decrypt, new Set(['anthropic']))
    expect(keys.size).toBe(0)
  })

  test('a row that cannot be decrypted is skipped', () => {
    const keys = pickUniqueProviderKeys([row('openai', 'k1')], () => { throw new Error('bad') })
    expect(keys.size).toBe(0)
  })

  test('routing offers another provider only when a stored key exists', () => {
    const policy: AiModelPolicy = { allowedModels: null, fallbackEnabled: true, fallbackModels: ['anthropic:claude-sonnet-5-5'], maxCostPerRequestMicrousd: null }
    const plan = (stored: Set<string>) => planModelRoute({
      primary: { provider: 'openai', model: 'gpt-4o-mini' }, estimatedInputTokens: 100, maxOutputTokens: 100, policy,
      hasCredential: (p) => p === 'openai' || stored.has(p),
    })
    expect(plan(new Set()).candidates.map((c) => c.provider)).toEqual(['openai'])
    expect(plan(new Set()).rejected.some((r) => r.reason === 'no_credential')).toBe(true)
    expect(plan(new Set(['anthropic'])).candidates.map((c) => c.provider)).toEqual(['openai', 'anthropic'])
  })
})
