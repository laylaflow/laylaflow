import { describe, expect, it } from 'bun:test'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { checkMetaSignature } from '@/services/meta-leadgen-webhook'
import { normalizeMetaSocialEvents } from '@/services/social-event-normalizer'
import { channelNotReadyReason, isInboundForNumber, newVerifyToken, newWhatsappCode, parseWhatsappSettings, WHATSAPP_CODE_PATTERN, whatsappPayload } from '@/services/virtual-office/office-whatsapp-rules'

const read = (path: string) => readFileSync(path, 'utf8')
const delivery = (to: string, id = 'wamid.1', from = '2348012345678') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: to }, contacts: [{ wa_id: from, profile: { name: 'Ada' } }], messages: [{ id, from, type: 'text', timestamp: '1760000000', text: { body: 'Is my order ready?' } }], statuses: [{ id: 'x', recipient_id: from, status: 'delivered' }] } }] }],
})

describe('WhatsApp channel settings', () => {
  it('makes unguessable addresses and tokens', () => {
    expect(WHATSAPP_CODE_PATTERN.test(newWhatsappCode())).toBe(true)
    expect(newWhatsappCode()).not.toBe(newWhatsappCode())
    expect(newVerifyToken().length).toBeGreaterThanOrEqual(20)
  })
  it('validates the phone number id and app secret', () => {
    expect(parseWhatsappSettings({ enabled: 'x' }).ok).toBe(false)
    expect(parseWhatsappSettings({ enabled: true, phoneNumberId: 'abc' }).ok).toBe(false)
    expect(parseWhatsappSettings({ enabled: true, phoneNumberId: '1234567', appSecret: 'short' }).ok).toBe(false)
    const parsed = parseWhatsappSettings({ enabled: true, phoneNumberId: '1234567', appSecret: 'a'.repeat(32) })
    expect(parsed.ok && parsed.settings.phoneNumberId).toBe('1234567')
    const keep = parseWhatsappSettings({ enabled: false, phoneNumberId: '1234567' })
    expect(keep.ok && keep.settings.appSecret).toBeUndefined()
  })
  it('cannot be switched on without a number and a secret', () => {
    expect(channelNotReadyReason({ phoneNumberId: null, hasSecret: true })).toContain('phone number ID')
    expect(channelNotReadyReason({ phoneNumberId: '12345', hasSecret: false })).toContain('app secret')
    expect(channelNotReadyReason({ phoneNumberId: '12345', hasSecret: true })).toBeNull()
  })
})

describe('what starts a run', () => {
  const events = normalizeMetaSocialEvents(delivery('55555'))
  it('only a customer message to the office own number', () => {
    const inbound = events.filter(event => isInboundForNumber(event, '55555'))
    expect(inbound).toHaveLength(1)
    expect(events.filter(event => isInboundForNumber(event, '99999'))).toHaveLength(0)
  })
  it('turns a message into a payload with a fixed id per message', () => {
    const payload = whatsappPayload(events.find(event => event.kind === 'message')!)
    expect(payload.event_id).toBe('whatsapp:wamid.1')
    expect(payload.whatsapp_number).toBe('2348012345678')
    expect(payload.message).toBe('Is my order ready?')
    expect(String(payload.subject)).toContain('Ada')
  })
})

describe('Meta signature', () => {
  it('accepts the right secret and refuses a wrong one or none', () => {
    const raw = JSON.stringify(delivery('55555'))
    const header = `sha256=${createHmac('sha256', 'secret-secret-secret').update(raw).digest('hex')}`
    expect(checkMetaSignature('secret-secret-secret', raw, header).ok).toBe(true)
    expect(checkMetaSignature('other-other-other-x', raw, header).ok).toBe(false)
    expect(checkMetaSignature('secret-secret-secret', raw, null).ok).toBe(false)
  })
})

describe('the channel is private, limited and approval-gated', () => {
  const service = read('src/services/virtual-office/office-whatsapp.ts')
  const route = read('src/app/api/webhooks/office/whatsapp/[code]/route.ts')
  const admin = read('src/app/api/v1/virtual-office/whatsapp/route.ts')
  it('keeps the table server-only and the secret sealed', () => {
    const migration = read('supabase/migrations/0230_office_whatsapp_channels.sql')
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('from anon, authenticated')
    expect(service).toContain('encryptCredential(')
    expect(admin).not.toContain('app_secret')
  })
  it('checks the signature before reading any message, and limits before starting a run', () => {
    expect(service.indexOf('checkMetaSignature(')).toBeLessThan(service.indexOf('JSON.parse(rawBody)'))
    expect(service.indexOf('limitIntakeOffice')).toBeLessThan(service.indexOf('startIntakeRun'))
    expect(route.lastIndexOf('await limitIntakeClient(')).toBeLessThan(route.indexOf('await readRawBodyWithLimit('))
    expect(service).toContain('row.enabled !== true')
  })
  it('never sends a message from the webhook; a reply is only an approved proposal', () => {
    expect(service).not.toContain('send_text')
    expect(service).not.toContain('graph.facebook.com')
    expect(read('src/services/agent-tool-broker.ts')).toContain("whatsapp: ['send_text']")
  })
  it('lets only owners and admins change it', () => {
    expect(admin).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(read('src/components/office/office-node-studio.tsx')).toContain('<WhatsappChannelCard />')
  })
})
