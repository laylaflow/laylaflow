import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import {
  definitionHasWhatsappTriggerFor,
  dispatchWhatsappTriggers,
  idempotencyKeyForWhatsappMessage,
  whatsappTriggerData,
} from '@/services/whatsapp-trigger-dispatch'
import type { NormalizedSocialEvent } from '@/services/social-event-normalizer'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

function event(overrides: Partial<NormalizedSocialEvent> = {}): NormalizedSocialEvent {
  return {
    id: 'wamid.123', platform: 'whatsapp', kind: 'message', sourceEventType: 'messages', direction: 'inbound',
    accountId: 'phone-A', senderId: '2348000000001', senderName: 'Ada', recipientId: 'phone-A', text: 'hello',
    messageType: 'text', timestamp: '2026-12-17T10:00:00Z', conversationId: '', postId: '', mediaId: '',
    status: '', attachments: [], ...overrides,
  }
}

function whatsappNode(phoneNumberId: string, extra: Record<string, unknown> = {}) {
  return { id: 'w', type: 'whatsapp_trigger', position: { x: 0, y: 0 }, data: { phoneNumberId, ...extra } }
}

describe('WhatsApp trigger fan-out', () => {
  test('idempotency key is per message and per workflow', () => {
    expect(idempotencyKeyForWhatsappMessage('wamid.1', 'wf-a')).toBe('whatsapp:wamid.1:wf-a')
    expect(idempotencyKeyForWhatsappMessage('wamid.1', 'wf-a')).not.toBe(idempotencyKeyForWhatsappMessage('wamid.1', 'wf-b'))
  })

  test('a definition matches only an enabled trigger bound to the delivering number', () => {
    const def = (nodes: unknown[]) => ({ nodes, edges: [] })
    expect(definitionHasWhatsappTriggerFor(def([whatsappNode('phone-A')]), 'phone-A')).toBe(true)
    expect(definitionHasWhatsappTriggerFor(def([whatsappNode('phone-B')]), 'phone-A')).toBe(false)
    expect(definitionHasWhatsappTriggerFor(def([whatsappNode('phone-A', { enabled: false })]), 'phone-A')).toBe(false)
    expect(definitionHasWhatsappTriggerFor(def([whatsappNode('')]), 'phone-A')).toBe(false)
    expect(definitionHasWhatsappTriggerFor(def([whatsappNode('phone-A')]), '')).toBe(false)
    expect(definitionHasWhatsappTriggerFor(def([{ id: 'x', type: 'manual_trigger', data: { phoneNumberId: 'phone-A' } }]), 'phone-A')).toBe(false)
    expect(definitionHasWhatsappTriggerFor(null, 'phone-A')).toBe(false)
  })

  test('trigger data carries the message fields and drops absent ones', () => {
    const data = whatsappTriggerData(event({ mediaId: '', senderName: '' }))
    expect(data.senderPhone).toBe('2348000000001')
    expect(data.senderName).toBe('2348000000001')
    expect(data.text).toBe('hello')
    expect('mediaId' in data).toBe(false)
    expect(whatsappTriggerData(event({ mediaId: 'm-9' })).mediaId).toBe('m-9')
  })

  describe('dispatch against the fake database', () => {
    const rows: Record<string, FakeRow[]> = {}
    const originalFrom = (supabaseAdmin as unknown as { from: unknown }).from
    const bound = { nodes: [whatsappNode('phone-A')], edges: [], variables: [] }

    beforeEach(() => {
      for (const key of Object.keys(rows)) delete rows[key]
      rows[TABLES.projects] = [{ id: 'proj-1', org_id: 'org-1' }, { id: 'proj-2', org_id: 'org-2' }]
      rows[TABLES.organizations] = [{ id: 'org-1', settings: {} }, { id: 'org-2', settings: {} }]
      rows[TABLES.workflows] = [
        { id: 'wf-bound', project_id: 'proj-1', name: 'Bound', is_active: true, definition: bound, version: 1 },
        { id: 'wf-other-number', project_id: 'proj-1', name: 'Other', is_active: true, version: 1,
          definition: { nodes: [whatsappNode('phone-B')], edges: [], variables: [] } },
        { id: 'wf-other-org', project_id: 'proj-2', name: 'Other org', is_active: true, definition: bound, version: 1 },
      ]
      rows[TABLES.executions] = []
      ;(supabaseAdmin as unknown as { from: unknown }).from = createFakeSupabaseFrom(rows) as never
    })
    afterEach(() => { (supabaseAdmin as unknown as { from: unknown }).from = originalFrom })

    const persisted = () => rows.workflow_trigger_events ?? []

    test('persists a normalized WhatsApp event before asynchronous workflow discovery', async () => {
      const count = await dispatchWhatsappTriggers({ orgId: 'org-1', phoneNumberId: 'phone-A', event: event() })
      expect(count).toBe(1)
      expect(persisted()).toHaveLength(1)
      expect(persisted()[0]).toMatchObject({
        event_type: 'whatsapp',
        source_event_id: 'wamid.123',
        org_id: 'org-1',
        payload: { phoneNumberId: 'phone-A', triggerData: { text: 'hello', messageId: 'wamid.123' } },
      })
    })

    test('duplicate inbound message ids persist exactly one event', async () => {
      await dispatchWhatsappTriggers({ orgId: 'org-1', phoneNumberId: 'phone-A', event: event() })
      await dispatchWhatsappTriggers({ orgId: 'org-1', phoneNumberId: 'phone-A', event: event() })
      expect(persisted()).toHaveLength(1)
    })

    test('a message without Meta id starts nothing', async () => {
      const count = await dispatchWhatsappTriggers({ orgId: 'org-1', phoneNumberId: 'phone-A', event: event({ id: null }) })
      expect(count).toBe(0)
      expect(persisted()).toHaveLength(0)
    })

    test('a message without a delivering number starts nothing', async () => {
      const count = await dispatchWhatsappTriggers({ orgId: 'org-1', phoneNumberId: '', event: event() })
      expect(count).toBe(0)
      expect(persisted()).toHaveLength(0)
    })
  })
})
