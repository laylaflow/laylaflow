/**
 * Native webhook subscriptions — event catalog, envelope and signing
 * contract tests.
 *
 * The signing contract is the load-bearing guarantee: a subscriber must be
 * able to verify LaylaFlow event deliveries with the same helper LaylaFlow
 * ships for verifying inbound webhooks
 * (verifyLaylaFlowTimestampedHmac).
 */

import { describe, it, expect } from 'bun:test'
import {
  EVENT_API_VERSION,
  EVENT_CATALOG,
  PLATFORM_EVENT_TYPES,
  ALL_EVENT_TYPES,
  SUBSCRIPTION_TEST_EVENT_TYPE,
  isEventType,
  isSubscribableEventType,
  buildEventEnvelope,
} from '@/services/event-catalog'
import { signLaylaFlowEventDelivery, verifyLaylaFlowTimestampedHmac } from '@/services/webhook-signatures'

describe('event catalog', () => {
  it('exposes exactly the five v1 event types', () => {
    expect(ALL_EVENT_TYPES).toHaveLength(5)
    expect(PLATFORM_EVENT_TYPES).toEqual([
      'execution.completed',
      'execution.failed',
      'workflow.published',
      'credential.rotated',
    ])
    expect(SUBSCRIPTION_TEST_EVENT_TYPE).toBe('subscription.test')
  })

  it('documents every event with a description and data fields', () => {
    for (const type of ALL_EVENT_TYPES) {
      const def = EVENT_CATALOG[type]
      expect(def.description.length).toBeGreaterThan(10)
      expect(def.dataFields.length).toBeGreaterThan(0)
    }
  })

  it('isSubscribableEventType accepts platform events only', () => {
    expect(isSubscribableEventType('execution.completed')).toBe(true)
    expect(isSubscribableEventType('workflow.published')).toBe(true)
    // The test event is delivered directly to one subscription; users cannot
    // subscribe to it.
    expect(isSubscribableEventType(SUBSCRIPTION_TEST_EVENT_TYPE)).toBe(false)
    expect(isSubscribableEventType('not.an.event')).toBe(false)
    expect(isSubscribableEventType(42)).toBe(false)
  })

  it('isEventType accepts every catalog entry', () => {
    for (const type of ALL_EVENT_TYPES) expect(isEventType(type)).toBe(true)
    expect(isEventType('exec.completed')).toBe(false)
  })

  it('envelopes carry the stable contract fields', () => {
    const envelope = buildEventEnvelope({
      eventId: 'exec:ex-1:completed',
      type: 'execution.completed',
      orgId: 'org-1',
      data: { executionId: 'ex-1' },
      createdAt: new Date('2026-11-20T09:00:00Z'),
    })
    expect(envelope.id).toBe('exec:ex-1:completed')
    expect(envelope.type).toBe('execution.completed')
    expect(envelope.api_version).toBe(EVENT_API_VERSION)
    expect(envelope.created_at).toBe('2026-11-20T09:00:00.000Z')
    expect(envelope.org_id).toBe('org-1')
    expect(envelope.data).toEqual({ executionId: 'ex-1' })
  })

  it('never mutates the data object it is given', () => {
    const data = { executionId: 'ex-1' }
    buildEventEnvelope({ eventId: 'e', type: 'execution.completed', orgId: 'org', data })
    expect(data).toEqual({ executionId: 'ex-1' })
  })
})

describe('event delivery signing contract', () => {
  const secret = 'a'.repeat(64)
  const body = JSON.stringify({ id: 'exec:ex-1:completed', type: 'execution.completed' })

  it('produces a signature that verifyLaylaFlowTimestampedHmac accepts', () => {
    const timestamp = 1_763_624_800 // unix seconds
    const signature = signLaylaFlowEventDelivery(secret, timestamp, body)
    expect(signature).toMatch(/^[a-f0-9]{64}$/)
    expect(verifyLaylaFlowTimestampedHmac(secret, body, signature, String(timestamp), timestamp * 1000)).toBe(true)
  })

  it('rejects a tampered body or wrong secret', () => {
    const timestamp = 1_763_624_800
    const signature = signLaylaFlowEventDelivery(secret, timestamp, body)
    expect(verifyLaylaFlowTimestampedHmac(secret, body + ' ', signature, String(timestamp), timestamp * 1000)).toBe(false)
    expect(verifyLaylaFlowTimestampedHmac('b'.repeat(64), body, signature, String(timestamp), timestamp * 1000)).toBe(false)
    expect(verifyLaylaFlowTimestampedHmac(secret, body, signature, String(timestamp + 3600), timestamp * 1000)).toBe(false)
  })
})
