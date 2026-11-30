import { describe, expect, it } from 'bun:test'
import { normalizeMetaSocialEvents, attachSocialEventToTriggerData, type NormalizedSocialEvent } from '@/services/social-event-normalizer'

describe('Meta social event normalization', () => {
  it('normalizes every WhatsApp message in a batched webhook and keeps status updates separate', () => {
    const events = normalizeMetaSocialEvents({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'business-1',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: 'phone-1' },
            contacts: [{ wa_id: '15550001', profile: { name: 'Ada' } }],
            messages: [
              { id: 'wamid.1', from: '15550001', timestamp: '1796000000', type: 'text', text: { body: 'Hello' } },
              { id: 'wamid.2', from: '15550001', timestamp: '1796000001', type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } },
            ],
            statuses: [{ id: 'wamid.sent', recipient_id: '15550001', status: 'delivered', timestamp: '1796000002' }],
          },
        }],
      }],
    })
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({
      id: 'wamid.1', platform: 'whatsapp', kind: 'message', sourceEventType: 'messages', direction: 'inbound',
      senderId: '15550001', senderName: 'Ada', recipientId: 'phone-1', text: 'Hello',
    })
    expect(events[1]).toMatchObject({
      id: 'wamid.2', kind: 'message', messageType: 'image', mediaId: 'media-1',
      attachments: [{ type: 'image', id: 'media-1', url: '' }],
    })
    expect(events[2]).toMatchObject({ id: 'wamid.sent', kind: 'message_status', direction: 'system', status: 'delivered' })
    expect(JSON.stringify(events)).not.toContain('access_token')
  })

  it('normalizes Messenger inbound and outbound messages without confusing echoes for customer messages', () => {
    const events = normalizeMetaSocialEvents({
      object: 'page',
      entry: [{
        id: 'page-1',
        messaging: [
          { sender: { id: 'customer-1' }, recipient: { id: 'page-1' }, timestamp: 1796000000000, message: { mid: 'mid.in', text: 'Can you help?' } },
          { sender: { id: 'page-1' }, recipient: { id: 'customer-1' }, timestamp: 1796000001000, message: { mid: 'mid.out', text: 'Of course', is_echo: true } },
        ],
      }],
    })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ id: 'mid.in', platform: 'messenger', sourceEventType: 'messaging', direction: 'inbound', text: 'Can you help?' })
    expect(events[1]).toMatchObject({ id: 'mid.out', platform: 'messenger', direction: 'outbound', text: 'Of course' })
  })

  it('normalizes Instagram comments across every entry and rejects unrelated feed changes', () => {
    const events = normalizeMetaSocialEvents({
      object: 'instagram',
      entry: [
        { id: 'ig-1', changes: [{ field: 'comments', value: { id: 'comment-1', text: 'Price?', from: { id: 'user-1', name: 'Tunde' }, media: { id: 'media-1' }, timestamp: '2026-11-30T08:00:00Z' } }] },
        { id: 'ig-2', changes: [{ field: 'feed', value: { item: 'post', verb: 'add', id: 'post-1' } }, { field: 'mentions', value: { id: 'mention-1', text: '@brand', media_id: 'media-2' } }] },
      ],
    })
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ id: 'comment-1', platform: 'instagram', kind: 'comment', sourceEventType: 'comments', senderName: 'Tunde', mediaId: 'media-1' })
    expect(events[1]).toMatchObject({ id: 'mention-1', kind: 'mention', mediaId: 'media-2' })
  })

  it('bounds the number of normalized events', () => {
    const messages = Array.from({ length: 120 }, (_, i) => ({ id: `m-${i}`, from: '1', type: 'text', text: { body: 'hi' } }))
    const events = normalizeMetaSocialEvents({
      object: 'whatsapp_business_account',
      entry: [{ id: 'b', changes: [{ field: 'messages', value: { messages } }] }],
    })
    expect(events).toHaveLength(100)
  })

  it('exposes polling-platform mentions through the same trigger.socialEvents path as Meta webhooks', () => {
    const socialEvent: NormalizedSocialEvent = {
      id: 'x-1', platform: 'x', kind: 'mention', sourceEventType: 'mentions',
      direction: 'inbound', accountId: 'account-1', senderId: 'sender-1',
      senderName: 'ada', recipientId: 'account-1', text: 'Hello', messageType: 'post',
      timestamp: '2026-11-30T08:00:00Z', conversationId: 'x-1', postId: 'x-1',
      mediaId: '', status: '', attachments: [],
    }
    const triggerData = attachSocialEventToTriggerData({
      eventTriggerId: 'trigger-1', integration: 'x', event: 'new_mention', eventId: 'x-1', data: socialEvent,
    }, socialEvent)
    expect(triggerData.socialEvent).toEqual(socialEvent)
    expect(triggerData.socialEvents).toEqual([socialEvent])
    expect(triggerData.data).toEqual(socialEvent)

    const ordinary = attachSocialEventToTriggerData({ eventTriggerId: 'trigger-2', data: { id: 'plain' } }, { id: 'plain' })
    expect('socialEvents' in ordinary).toBe(false)
  })
})
