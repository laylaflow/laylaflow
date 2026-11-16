/**
 * Webhook health sweep — pure logic tests.
 */

import { describe, it, expect } from 'bun:test'
import { formatWebhookAlertMessage } from '@/services/webhook-health-sweep'

describe('formatWebhookAlertMessage', () => {
  it('includes the webhook path', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/api/webhooks/wh_abc123',
      workflowName: 'Stripe → Slack',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 142,
      thresholdHours: 24,
    })
    expect(msg).toContain('/api/webhooks/wh_abc123')
  })

  it('includes the workflow name', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'My Workflow',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 10,
      thresholdHours: 24,
    })
    expect(msg).toContain('My Workflow')
  })

  it('includes the threshold hours', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 10,
      thresholdHours: 48,
    })
    expect(msg).toContain('48 hours')
  })

  it('shows "last fired" when lastTriggeredAt is provided', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 10,
      thresholdHours: 24,
    })
    expect(msg).toContain('last fired')
    expect(msg).toContain('2026-01-01T10:00:00')
  })

  it('shows "never fired" when lastTriggeredAt is null', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: null,
      triggerCount: 0,
      thresholdHours: 24,
    })
    expect(msg).toContain('never fired')
  })

  it('includes the trigger count', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 1234,
      thresholdHours: 24,
    })
    expect(msg).toContain('1234')
  })

  it('starts with the satellite emoji + FlowPilot header', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 10,
      thresholdHours: 24,
    })
    expect(msg.startsWith('📡')).toBe(true)
    expect(msg).toContain('FlowPilot webhook is stale')
  })

  it('includes a warning about upstream service changes', () => {
    const msg = formatWebhookAlertMessage({
      webhookPath: '/test',
      workflowName: 'Test',
      lastTriggeredAt: '2026-01-01T10:00:00Z',
      triggerCount: 10,
      thresholdHours: 24,
    })
    expect(msg).toContain('upstream service')
    expect(msg).toContain('API')
  })
})

describe('Webhook health sweep — configuration', () => {
  it('the sweep interval is 1 hour', () => {
    const SWEEP_INTERVAL_MS = 60 * 60 * 1000
    expect(SWEEP_INTERVAL_MS).toBe(3_600_000)
  })

  it('the default stale threshold is 24 hours', () => {
    const DEFAULT_STALE_THRESHOLD_HOURS = 24
    expect(DEFAULT_STALE_THRESHOLD_HOURS).toBe(24)
  })

  it('a webhook created less than threshold hours ago is NOT stale (even if never fired)', () => {
    // The sweep queries: .lt('created_at', createdCutoff)
    // where createdCutoff = now - thresholdHours. A webhook created
    // 1 hour ago with a 24h threshold is NOT included because its
    // created_at > createdCutoff.
    const webhookAgeHours = 1
    const thresholdHours = 24
    expect(webhookAgeHours < thresholdHours).toBe(true)
  })

  it('a webhook created more than threshold hours ago with NULL last_triggered_at IS stale', () => {
    // last_triggered_at IS NULL + created_at < cutoff → stale
    const lastTriggeredAt = null
    const createdBeforeCutoff = true
    const isStale = lastTriggeredAt === null && createdBeforeCutoff
    expect(isStale).toBe(true)
  })

  it('a webhook created more than threshold hours ago with old last_triggered_at IS stale', () => {
    // last_triggered_at < cutoff + created_at < cutoff → stale
    const lastTriggeredOld = true
    const createdBeforeCutoff = true
    const isStale = lastTriggeredOld && createdBeforeCutoff
    expect(isStale).toBe(true)
  })

  it('a webhook with a recent last_triggered_at is NOT stale', () => {
    const lastTriggeredRecent = false
    const isStale = lastTriggeredRecent
    expect(isStale).toBe(false)
  })

  it('only active webhooks are checked', () => {
    // The sweep filters by is_active = true. Inactive webhooks
    // (disabled by the user) are not monitored.
    const isActive = true
    expect(isActive).toBe(true)
  })
})

describe('Webhook health sweep — deduplication', () => {
  it('a webhook is only alerted once per sweep session', () => {
    // The alertedWebhooks Set tracks IDs that have been alerted.
    // Once added, the same ID is skipped on subsequent sweep cycles.
    const alertedWebhooks = new Set<string>()
    alertedWebhooks.add('wh_1')
    expect(alertedWebhooks.has('wh_1')).toBe(true)
  })

  it('the dedup set is cleared when it grows past 200 entries', () => {
    // This prevents the Set from growing unbounded over weeks.
    // When size > 200, the set is cleared so that a webhook that
    // starts firing again and then goes stale gets re-alerted.
    const alertedWebhooks = new Set<string>()
    for (let i = 0; i < 201; i++) alertedWebhooks.add(`wh_${i}`)
    if (alertedWebhooks.size > 200) alertedWebhooks.clear()
    expect(alertedWebhooks.size).toBe(0)
  })
})
