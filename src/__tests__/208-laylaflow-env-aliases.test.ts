import { afterEach, describe, expect, it } from 'bun:test'
import { applyEnvironmentAliases } from '@/lib/env'

const pairs = [
  ['FLOWPILOT_WORKFLOW_GENERATION_MODEL', 'LAYLAFLOW_WORKFLOW_GENERATION_MODEL'],
  ['FLOWPILOT_LOCAL_AI_BASE_URL', 'LAYLAFLOW_LOCAL_AI_BASE_URL'],
  ['FLOWPILOT_AI_OPENAI_PRICING_REGION', 'LAYLAFLOW_AI_OPENAI_PRICING_REGION'],
  // Dynamic provider pricing dimensions must be covered by the prefix bridge.
  ['FLOWPILOT_AI_MISTRAL_PRICING_REGION', 'LAYLAFLOW_AI_MISTRAL_PRICING_REGION'],
] as const

const previous = new Map<string, string | undefined>()
for (const [legacy, current] of pairs) {
  previous.set(legacy, process.env[legacy])
  previous.set(current, process.env[current])
}

afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('LaylaFlow environment aliases', () => {
  it('accepts the new prefix and exposes it to legacy runtime readers', () => {
    for (const [legacy, current] of pairs) {
      delete process.env[legacy]
      process.env[current] = 'new-value'
    }
    applyEnvironmentAliases()
    for (const [legacy] of pairs) expect(process.env[legacy]).toBe('new-value')
  })

  it('accepts legacy deployment values when the new prefix is absent', () => {
    for (const [legacy, current] of pairs) {
      process.env[legacy] = 'legacy-value'
      delete process.env[current]
    }
    applyEnvironmentAliases()
    for (const [, current] of pairs) expect(process.env[current]).toBe('legacy-value')
  })

  it('gives the LaylaFlow prefix precedence when both values exist', () => {
    for (const [legacy, current] of pairs) {
      process.env[legacy] = 'old-value'
      process.env[current] = 'new-value'
    }
    applyEnvironmentAliases()
    for (const [legacy] of pairs) expect(process.env[legacy]).toBe('new-value')
  })
})

describe('LaylaFlow dynamic environment aliases', () => {
  it('bridges provider-specific settings that are not in the explicit alias list', () => {
    delete process.env.FLOWPILOT_AI_MISTRAL_PRICING_REGION
    process.env.LAYLAFLOW_AI_MISTRAL_PRICING_REGION = 'eu-west'
    applyEnvironmentAliases()
    const bridged = (): string | undefined => process.env.FLOWPILOT_AI_MISTRAL_PRICING_REGION
    expect(bridged()).toBe('eu-west')
  })
})
