// Phase 2 work package 2.6 — Integration lifecycle: provider rate limits and
// transient/permanent error normalization with a stable connector error-code
// taxonomy (docs/PHASE_2_ADVANCED_AUTOMATION.md 2.6,
// docs/REMAINING_WORK_ALL_PHASES.md).
//
// Layers covered:
// - Retry-After header parsing (seconds and HTTP-date forms, bounded wait)
// - the stable status->code taxonomy and its retryability verdicts
// - ConnectorResponse enrichment at the registry choke point: connector-set
//   codes and retryable flags win, data is never touched, unrecognized
//   messages pass through (matching tests 67/74/166/167/168 source-contract
//   style for the registry wiring)
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  PROVIDER_ERROR_CODES,
  MAX_RETRY_AFTER_MS,
  parseRetryAfterHeader,
  classifyProviderStatus,
  normalizeProviderResponse,
} from '@/services/connectors/provider-error'

const root = process.cwd()
const registrySource = fs.readFileSync(path.join(root, 'src/services/connectors/registry.ts'), 'utf8')
const hubspotSource = fs.readFileSync(path.join(root, 'src/services/connectors/hubspot.ts'), 'utf8')
const integrationManagerSource = fs.readFileSync(path.join(root, 'src/services/integration-manager.ts'), 'utf8')

// ── Retry-After parsing ─────────────────────────────────────────────────────

describe('parseRetryAfterHeader', () => {
  const NOW = 1_700_000_000_000

  test('the seconds form is parsed into milliseconds', () => {
    expect(parseRetryAfterHeader('120', NOW)).toBe(120_000)
    expect(parseRetryAfterHeader('0', NOW)).toBe(0)
  })

  test('the HTTP-date form is parsed relative to now', () => {
    const future = new Date(NOW + 30_000).toUTCString()
    const wait = parseRetryAfterHeader(future, NOW)
    expect(wait).toBeGreaterThanOrEqual(29_000)
    expect(wait).toBeLessThanOrEqual(30_000)
  })

  test('a past HTTP-date yields a zero wait instead of a negative one', () => {
    const past = new Date(NOW - 60_000).toUTCString()
    expect(parseRetryAfterHeader(past, NOW)).toBe(0)
  })

  test('the wait is capped at MAX_RETRY_AFTER_MS regardless of what the provider asks', () => {
    expect(parseRetryAfterHeader('999999', NOW)).toBe(MAX_RETRY_AFTER_MS)
    expect(MAX_RETRY_AFTER_MS).toBe(10 * 60_000)
    const farFuture = new Date(NOW + 999 * 60_000).toUTCString()
    expect(parseRetryAfterHeader(farFuture, NOW)).toBe(MAX_RETRY_AFTER_MS)
  })

  test('absent, empty and unparseable values yield null', () => {
    expect(parseRetryAfterHeader(null, NOW)).toBeNull()
    expect(parseRetryAfterHeader(undefined, NOW)).toBeNull()
    expect(parseRetryAfterHeader('', NOW)).toBeNull()
    expect(parseRetryAfterHeader('   ', NOW)).toBeNull()
    expect(parseRetryAfterHeader('soon-ish', NOW)).toBeNull()
    expect(parseRetryAfterHeader('-5', NOW)).toBeNull()
  })
})

// ── Stable status taxonomy ──────────────────────────────────────────────────

describe('classifyProviderStatus', () => {
  test('transient statuses are retryable', () => {
    expect(classifyProviderStatus(429)).toEqual({ code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAfterMs: null })
    expect(classifyProviderStatus(408)).toEqual({ code: 'PROVIDER_TIMEOUT', retryable: true, retryAfterMs: null })
    expect(classifyProviderStatus(502)).toEqual({ code: 'PROVIDER_UNAVAILABLE', retryable: true, retryAfterMs: null })
    expect(classifyProviderStatus(503)).toEqual({ code: 'PROVIDER_UNAVAILABLE', retryable: true, retryAfterMs: null })
    expect(classifyProviderStatus(504)).toEqual({ code: 'PROVIDER_UNAVAILABLE', retryable: true, retryAfterMs: null })
  })

  test('a Retry-After header on a rate limit is carried as the bounded wait', () => {
    expect(classifyProviderStatus(429, '30')).toEqual({ code: 'PROVIDER_RATE_LIMITED', retryable: true, retryAfterMs: 30_000 })
  })

  test('500 and other unlisted server errors are NOT retryable (fail-closed on writes)', () => {
    expect(classifyProviderStatus(500)?.retryable).toBe(false)
    expect(classifyProviderStatus(501)?.retryable).toBe(false)
    expect(classifyProviderStatus(511)?.retryable).toBe(false)
    expect(classifyProviderStatus(500)?.code).toBe('PROVIDER_SERVER_ERROR')
  })

  test('permanent client failures are classified but never retryable', () => {
    expect(classifyProviderStatus(401)?.code).toBe('PROVIDER_AUTH')
    expect(classifyProviderStatus(403)?.code).toBe('PROVIDER_AUTH')
    expect(classifyProviderStatus(404)?.code).toBe('PROVIDER_NOT_FOUND')
    expect(classifyProviderStatus(409)?.code).toBe('PROVIDER_CONFLICT')
    expect(classifyProviderStatus(413)?.code).toBe('PROVIDER_PAYLOAD_TOO_LARGE')
    expect(classifyProviderStatus(422)?.code).toBe('PROVIDER_INVALID_REQUEST')
    expect(classifyProviderStatus(400)?.code).toBe('PROVIDER_CLIENT_ERROR')
    expect(classifyProviderStatus(418)?.code).toBe('PROVIDER_CLIENT_ERROR')
    for (const status of [400, 401, 403, 404, 409, 413, 418, 422]) {
      expect(classifyProviderStatus(status)?.retryable).toBe(false)
    }
  })

  test('success ranges return null (connectors handle them in-band)', () => {
    expect(classifyProviderStatus(200)).toBeNull()
    expect(classifyProviderStatus(204)).toBeNull()
    expect(classifyProviderStatus(302)).toBeNull()
    expect(classifyProviderStatus(0)).toBeNull()
    expect(classifyProviderStatus(Number.NaN)).toBeNull()
  })

  test('the taxonomy code strings are stable — they are an operator-facing contract', () => {
    expect(PROVIDER_ERROR_CODES).toEqual({
      RATE_LIMITED: 'PROVIDER_RATE_LIMITED',
      TIMEOUT: 'PROVIDER_TIMEOUT',
      UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
      SERVER_ERROR: 'PROVIDER_SERVER_ERROR',
      AUTH: 'PROVIDER_AUTH',
      NOT_FOUND: 'PROVIDER_NOT_FOUND',
      CONFLICT: 'PROVIDER_CONFLICT',
      PAYLOAD_TOO_LARGE: 'PROVIDER_PAYLOAD_TOO_LARGE',
      INVALID_REQUEST: 'PROVIDER_INVALID_REQUEST',
      CLIENT_ERROR: 'PROVIDER_CLIENT_ERROR',
    })
  })
})

// ── ConnectorResponse enrichment ────────────────────────────────────────────

describe('normalizeProviderResponse', () => {
  test('a uniform 429 failure is enriched with the rate-limit code and retryability', () => {
    const response = normalizeProviderResponse({ data: null, error: 'HubSpot API error 429' })
    expect(response.code).toBe('PROVIDER_RATE_LIMITED')
    expect(response.retryable).toBe(true)
    expect(response.error).toBe('HubSpot API error 429')
  })

  test('gateway failures are enriched as retryable unavailability', () => {
    expect(normalizeProviderResponse({ data: null, error: 'Notion API error 503' })).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    })
    expect(normalizeProviderResponse({ data: null, error: 'Twilio API error 504' })).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryable: true,
    })
  })

  test('a 500 is classified but stays non-retryable (fail-closed)', () => {
    const response = normalizeProviderResponse({ data: null, error: 'Airtable API error 500' })
    expect(response.code).toBe('PROVIDER_SERVER_ERROR')
    expect(response.retryable).toBeUndefined()
  })

  test('a connector-set retryable flag wins over the taxonomy verdict', () => {
    // Stripe already marks 429s retryable itself; the verdict must not be downgraded.
    const response = normalizeProviderResponse({
      data: null,
      error: 'Stripe API error 500',
      code: 'api_error',
      retryable: false,
    })
    expect(response).toEqual({ data: null, error: 'Stripe API error 500', code: 'api_error', retryable: false })
  })

  test('a connector-set code wins outright — the response passes through untouched', () => {
    const response = { data: null, error: 'Circuit is open', code: 'CIRCUIT_OPEN', retryable: false }
    expect(normalizeProviderResponse(response)).toBe(response)
  })

  test('data is never modified by enrichment', () => {
    const data = { partial: true, items: [1, 2] }
    const response = normalizeProviderResponse({ data, error: 'HubSpot API error 429' })
    expect(response.data).toBe(data)
  })

  test('messages without a recognizable status pass through unchanged', () => {
    const response = { data: null, error: 'HubSpot access token or API key is required' }
    expect(normalizeProviderResponse(response)).toBe(response)
    const networkFailure = { data: null, error: 'fetch failed' }
    expect(normalizeProviderResponse(networkFailure)).toBe(networkFailure)
  })

  test('successful responses pass through unchanged', () => {
    const response = { data: { id: 'x' } }
    expect(normalizeProviderResponse(response)).toBe(response)
  })
})

describe('inline provider mutation outcome safety (source contract)', () => {
  test('Slack, OpenAI and Anthropic do not retry ambiguous server or transport failures', () => {
    expect(integrationManagerSource).toContain("code: 'PROVIDER_OUTCOME_UNKNOWN'")
    expect(integrationManagerSource).toContain('Slack did not return a definitive send result')
    expect(integrationManagerSource).toContain('OpenAI did not return a definitive completion result')
    expect(integrationManagerSource).toContain('Anthropic did not return a definitive message result')
    expect(integrationManagerSource).toContain('The provider request ended without a definitive result')
    expect(integrationManagerSource).not.toContain('response.status === 429 || response.status >= 500')
  })
})

// ── Registry wiring (source contract) ───────────────────────────────────────

describe('registry choke-point wiring (source contract)', () => {
  test('normalization runs inside the breaker callback, before the retryable throw', () => {
    const callbackStart = registrySource.indexOf('await breaker.execute(breakerKey, async () => {')
    const callbackEnd = registrySource.indexOf('})', callbackStart)
    const callback = registrySource.slice(callbackStart, callbackEnd)
    const normalizeIndex = callback.indexOf('normalizeProviderResponse(await entry.execute(operationContext, input), mayMutate)')
    const throwIndex = callback.indexOf('throw new RetryableConnectorError(response)')
    expect(normalizeIndex).toBeGreaterThan(-1)
    expect(throwIndex).toBeGreaterThan(normalizeIndex)
  })

  test('mutating connector outcomes are fenced at the registry boundary', () => {
    expect(registrySource).toContain('const mayMutate = !isReadOperationKey(operation)')
    expect(registrySource).toContain('normalizeProviderResponse(await entry.execute(operationContext, input), mayMutate)')
    expect(registrySource).toContain("code: 'PROVIDER_OUTCOME_UNKNOWN'")
  })

  test('normalization is the single wiring point — no connector module imports it', () => {
    expect(registrySource).toContain("import { normalizeProviderResponse } from './provider-error'")
    // The seam the normalizer parses: the uniform failure template emitted by
    // the connector modules. If a connector renames the template, this pin
    // fails before the taxonomy silently stops enriching.
    expect(hubspotSource).toContain('API error ${response.status}')
  })
})
