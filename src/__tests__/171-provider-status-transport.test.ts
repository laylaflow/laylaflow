import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { normalizeProviderResponse, providerStatusFields, PROVIDER_ERROR_CODES, MAX_RETRY_AFTER_MS } from '@/services/connectors/provider-error'
import type { ConnectorResponse } from '@/services/connectors/types'

describe('providerStatusFields', () => {
  it('transports the raw status and the parsed, bounded Retry-After wait', () => {
    const withHeader = providerStatusFields(429, '30')
    expect(withHeader.status).toBe(429)
    expect(withHeader.retryAfterMs).toBe(30_000)
    const httpDate = providerStatusFields(503, new Date(Date.now() + 5_000).toUTCString())
    expect(httpDate.retryAfterMs).toBeGreaterThan(0)
    expect(httpDate.retryAfterMs).toBeLessThanOrEqual(MAX_RETRY_AFTER_MS)
  })
  it('never claims a wait the provider did not send', () => {
    expect(providerStatusFields(500)).toEqual({ status: 500 })
    expect('retryAfterMs' in providerStatusFields(500)).toBe(false)
    expect(providerStatusFields(429, 'not-a-date')).toEqual({ status: 429 })
    expect('retryAfterMs' in providerStatusFields(429, 'not-a-date')).toBe(false)
  })
})

describe('normalizeProviderResponse classification from transported status', () => {
  it('classifies provider-specific messages that carry no status in the text', () => {
    const enriched = normalizeProviderResponse({ data: null, error: 'GitHub: Not Found', status: 404 })
    expect(enriched.code).toBe(PROVIDER_ERROR_CODES.NOT_FOUND)
    expect(enriched.retryable).toBeUndefined()
    const limited = normalizeProviderResponse({ data: null, error: 'Help Scout: slow down', status: 429, retryAfterMs: 2_000 })
    expect(limited.code).toBe(PROVIDER_ERROR_CODES.RATE_LIMITED)
    expect(limited.retryable).toBe(true)
    expect(limited.retryAfterMs).toBe(2_000)
  })
  it('a 500 stays terminal even when a module previously would have flagged it retryable', () => {
    const enriched = normalizeProviderResponse({ data: null, error: 'SendGrid API error 500', status: 500 })
    expect(enriched.code).toBe(PROVIDER_ERROR_CODES.SERVER_ERROR)
    expect(enriched.retryable).toBeUndefined()
  })
  it('in-band provider errors on a 200 (Slack ok:false) pass through unclassified', () => {
    const response: ConnectorResponse = { data: { ok: false }, error: 'Slack API error: channel_not_found', status: 200 }
    expect(normalizeProviderResponse(response)).toBe(response)
  })
  it('converts server errors on mutations to an ambiguous non-retryable outcome', () => {
    for (const status of [500, 502, 503, 504]) {
      const result = normalizeProviderResponse({
        data: null, error: `Provider API error ${status}`, status, retryable: true,
      }, true)
      expect(result.code).toBe('PROVIDER_OUTCOME_UNKNOWN')
      expect(result.retryable).toBe(false)
    }
  })
  it('keeps the existing read retry classification for transient server responses', () => {
    const result = normalizeProviderResponse({
      data: null, error: 'Provider API error 503', status: 503,
    }, false)
    expect(result.code).toBe(PROVIDER_ERROR_CODES.UNAVAILABLE)
    expect(result.retryable).toBe(true)
  })
  it('a connector-set code still wins outright even when the status is transported', () => {
    const response: ConnectorResponse = { data: null, error: 'Stripe API error 402', code: 'card_error', status: 402 }
    expect(normalizeProviderResponse(response)).toBe(response)
  })
  it('the message template remains the fallback for responses without transported status', () => {
    const enriched = normalizeProviderResponse({ data: null, error: 'Notion API error 503' })
    expect(enriched.code).toBe(PROVIDER_ERROR_CODES.UNAVAILABLE)
    expect(enriched.retryable).toBe(true)
  })
})

describe('connector module adoption contract', () => {
  const ADOPTED_MODULES = [
    'airtable', 'freshdesk', 'github', 'gmail-extra', 'google-calendar', 'google-sheets',
    'helpscout', 'hubspot', 'notion', 'openai-extra', 's3', 'salesforce', 'sendgrid',
    'slack-extra', 'stripe', 'twilio', 'zendesk',
  ]
  const MINIMUM_SITES: Record<string, number> = {
    'airtable': 4, 'freshdesk': 1, 'github': 6, 'gmail-extra': 2, 'google-calendar': 1,
    'google-sheets': 4, 'helpscout': 1, 'hubspot': 4, 'notion': 4, 'openai-extra': 1,
    's3': 3, 'salesforce': 3, 'sendgrid': 2, 'slack-extra': 2, 'stripe': 4, 'twilio': 3, 'zendesk': 1,
  }

  it('every connector module transports the raw provider status at its failure sites', () => {
    for (const name of ADOPTED_MODULES) {
      const src = fs.readFileSync(`src/services/connectors/${name}.ts`, 'utf8')
      // slack-extra carries the fields as `status: providerStatusFields(...)` and spreads them in its fail() helper.
      const sites = src.match(/(?:\.\.\.|\bstatus: )providerStatusFields\(/g) ?? []
      expect(sites.length).toBeGreaterThanOrEqual(MINIMUM_SITES[name])
    }
  })
  it('registry fences ambiguous mutations and connector throws', () => {
    const registry = fs.readFileSync('src/services/connectors/registry.ts', 'utf8')
    expect(registry).toContain('const mayMutate = !isReadOperationKey(operation)')
    expect(registry).toContain('normalizeProviderResponse(await entry.execute(operationContext, input), mayMutate)')
    expect(registry).toContain("code: 'PROVIDER_OUTCOME_UNKNOWN'")
  })
  it('new connector modules must adopt the transport too', () => {
    const exclusions = new Set(['registry.ts', 'types.ts', 'provider-error.ts', 'pagination.ts', 'http-client.ts', 'oauth-providers.ts', 'probe-diagnostics.ts', 'host-safety.ts'])
    const modules = fs.readdirSync('src/services/connectors').filter(f => f.endsWith('.ts') && !exclusions.has(f))
    for (const file of modules) {
      const src = fs.readFileSync(`src/services/connectors/${file}`, 'utf8')
      expect(src).toContain('providerStatusFields(')
    }
  })
  it('the unsafe ad-hoc 500-retryable flags are gone: the taxonomy owns retryability', () => {
    for (const name of ['helpscout', 'zendesk', 'freshdesk', 'sendgrid']) {
      const src = fs.readFileSync(`src/services/connectors/${name}.ts`, 'utf8')
      expect(src).not.toContain('retryable: response.status === 429 || response.status >= 500')
    }
    const stripe = fs.readFileSync('src/services/connectors/stripe.ts', 'utf8')
    expect(stripe).toContain('retryable: response.status === 429')
    expect(stripe).not.toContain('retryable: response.status === 429 || response.status >= 500')
    // gmail-extra keeps its stable connector code but its 429s are now retryable like every other module's.
    const gmail = fs.readFileSync('src/services/connectors/gmail-extra.ts', 'utf8')
    expect(gmail).toContain("code: 'GMAIL_API_ERROR'")
    expect(gmail).toContain('retryable: response.status === 429')
  })
  it('ConnectorResponse transports the raw status and bounded wait; the AI integration path passes them through', () => {
    const types = fs.readFileSync('src/services/connectors/types.ts', 'utf8')
    expect(types).toMatch(/status\?: number/)
    expect(types).toMatch(/retryAfterMs\?: number/)
    const manager = fs.readFileSync('src/services/integration-manager.ts', 'utf8')
    expect(manager).toContain('status: result.status, retryAfterMs: result.retryAfterMs')
  })
})
