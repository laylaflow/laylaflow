import { describe, expect, it } from 'bun:test'
import { AI_TIERS, SUGGESTED_TIER_MAPPING, parseTierMapping, resolveStepModel } from '@/services/ai-tiers'

describe('tier mapping validation', () => {
  it('accepts the suggested mapping', () => {
    const result = parseTierMapping(SUGGESTED_TIER_MAPPING)
    expect(result.ok).toBe(true)
  })

  it('accepts a partial mapping and drops blanks', () => {
    const result = parseTierMapping({ anthropic: { fast: 'claude-haiku-5-5', reasoning: '' } })
    expect(result).toEqual({ ok: true, mapping: { anthropic: { fast: 'claude-haiku-5-5' } } })
  })

  it('refuses a model that has no known price', () => {
    const result = parseTierMapping({ anthropic: { fast: 'made-up-model' } })
    expect(result.ok).toBe(false)
  })

  it('refuses a model from another provider', () => {
    expect(parseTierMapping({ openai: { fast: 'claude-haiku-5-5' } }).ok).toBe(false)
  })

  it('refuses unknown providers and tiers instead of ignoring them', () => {
    expect(parseTierMapping({ mystery: { fast: 'x' } }).ok).toBe(false)
    expect(parseTierMapping({ anthropic: { turbo: 'claude-haiku-5-5' } }).ok).toBe(false)
  })

  it('refuses the wrong shapes', () => {
    for (const bad of [null, 'x', [], { anthropic: 'claude-haiku-5-5' }, { anthropic: { fast: 5 } }]) expect(parseTierMapping(bad).ok).toBe(false)
  })

  it('suggests only models that can be priced', () => {
    for (const tiers of Object.values(SUGGESTED_TIER_MAPPING)) expect(Object.keys(tiers ?? {}).every(t => (AI_TIERS as readonly string[]).includes(t))).toBe(true)
  })
})

describe('resolving a step model', () => {
  const mapping = { anthropic: { fast: 'claude-haiku-5-5', reasoning: 'claude-opus-5-5' } }

  it('keeps the step model when no tier is chosen', () => {
    expect(resolveStepModel({ provider: 'anthropic', stepModel: 'claude-sonnet-5-5', tier: undefined, mapping })).toEqual({ model: 'claude-sonnet-5-5', source: 'step' })
  })

  it('ignores an unknown tier value', () => {
    expect(resolveStepModel({ provider: 'anthropic', stepModel: 'claude-sonnet-5-5', tier: 'turbo', mapping }).source).toBe('step')
  })

  it('uses the organization model for the chosen tier and the step provider', () => {
    expect(resolveStepModel({ provider: 'anthropic', stepModel: 'claude-sonnet-5-5', tier: 'reasoning', mapping })).toEqual({ model: 'claude-opus-5-5', source: 'tier', tier: 'reasoning' })
  })

  it('keeps the step model, and says why, when the tier is not set for that provider', () => {
    expect(resolveStepModel({ provider: 'openai', stepModel: 'gpt-4o-mini', tier: 'fast', mapping })).toEqual({ model: 'gpt-4o-mini', source: 'step', tier: 'fast', note: 'tier_not_set_for_provider' })
    expect(resolveStepModel({ provider: 'anthropic', stepModel: 'claude-sonnet-5-5', tier: 'balanced', mapping }).note).toBe('tier_not_set_for_provider')
  })

  it('keeps the step model with no mapping at all', () => {
    expect(resolveStepModel({ provider: 'anthropic', stepModel: 'm', tier: 'fast', mapping: null }).source).toBe('step')
  })

  it('never resolves for a provider that cannot have tiers', () => {
    expect(resolveStepModel({ provider: 'local', stepModel: 'm', tier: 'fast', mapping }).source).toBe('step')
  })
})
