import { describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import { officeEmailAddress, addressTag, buildEmailPayload, emailAddressFor, parseReceivedNotice, parseRecipient, splitSender, tagMatches, verifySvixSignature } from '@/services/inbound-email'

const secretBytes = crypto.randomBytes(24)
const secret = `whsec_${secretBytes.toString('base64')}`
const sign = (id: string, ts: string, body: string) => `v1,${crypto.createHmac('sha256', secretBytes).update(`${id}.${ts}.${body}`).digest('base64')}`

describe('inbound email: signature', () => {
  const now = Date.now(); const ts = String(Math.floor(now / 1000)); const body = '{"a":1}'
  test('accepts a good signature, including among several', () => {
    expect(verifySvixSignature(secret, { id: 'm1', timestamp: ts, signature: sign('m1', ts, body) }, body, now)).toBe(true)
    expect(verifySvixSignature(secret, { id: 'm1', timestamp: ts, signature: `v1,AAAA ${sign('m1', ts, body)}` }, body, now)).toBe(true)
  })
  test('rejects a changed body, wrong secret, stale or missing headers', () => {
    expect(verifySvixSignature(secret, { id: 'm1', timestamp: ts, signature: sign('m1', ts, body) }, '{"a":2}', now)).toBe(false)
    expect(verifySvixSignature('whsec_' + crypto.randomBytes(24).toString('base64'), { id: 'm1', timestamp: ts, signature: sign('m1', ts, body) }, body, now)).toBe(false)
    expect(verifySvixSignature(secret, { id: 'm1', timestamp: ts, signature: sign('m1', ts, body) }, body, now + 10 * 60 * 1000)).toBe(false)
    expect(verifySvixSignature(secret, { id: null, timestamp: ts, signature: sign('m1', ts, body) }, body, now)).toBe(false)
    expect(verifySvixSignature('', { id: 'm1', timestamp: ts, signature: sign('m1', ts, body) }, body, now)).toBe(false)
  })
})

describe('inbound email: addresses', () => {
  const hook = { id: 'wh_1', path: 'new-lead' }
  test('round-trips and binds the tag to the webhook', () => {
    const address = emailAddressFor(hook, 'in.example.com', 'srv')!
    const parsed = parseRecipient(`Layla <${address}>`, 'in.example.com')!
    expect(parsed.path).toBe('new-lead')
    expect(tagMatches('srv', 'wh_1', parsed.tag)).toBe(true)
    expect(tagMatches('srv', 'wh_2', parsed.tag)).toBe(false)
    expect(tagMatches('other', 'wh_1', parsed.tag)).toBe(false)
  })
  test('rejects other domains, bad tags and unusable paths', () => {
    expect(parseRecipient('new-lead-0123456789abcdef@evil.com', 'in.example.com')).toBeNull()
    expect(parseRecipient('new-lead@in.example.com', 'in.example.com')).toBeNull()
    expect(parseRecipient('new-lead-zz@in.example.com', 'in.example.com')).toBeNull()
    expect(emailAddressFor({ id: 'x', path: 'bad path/1' }, 'in.example.com', 'srv')).toBeNull()
    expect(emailAddressFor(hook, '', 'srv')).toBeNull()
    expect(addressTag('srv', 'wh_1')).toHaveLength(16)
  })
})

describe('inbound email: payload', () => {
  test('reads the notice and ignores other event types', () => {
    expect(parseReceivedNotice(JSON.stringify({ type: 'email.sent', data: { email_id: 'e' } }))).toBeNull()
    expect(parseReceivedNotice('nope')).toBeNull()
    const notice = parseReceivedNotice(JSON.stringify({ type: 'email.received', data: { email_id: 'e1', to: ['a@x.com'], from: 'Ana <ana@y.com>', subject: 'Hi' } }))!
    expect(notice.emailId).toBe('e1')
    expect(splitSender('Ana <ANA@y.com>')).toEqual({ name: 'Ana', address: 'ana@y.com' })
  })
  test('builds a deduplicated, size-clipped payload', () => {
    const notice = { emailId: 'e1', to: ['a@x.com'], from: 'Ana <ana@y.com>', subject: 'Hi' }
    const payload = buildEmailPayload(notice, { text: 'x'.repeat(50_000), attachments: [{ filename: 'a.pdf', content_type: 'application/pdf', size: 5 }] })
    expect(payload.event_id).toBe('email:e1')
    expect(payload.fromAddress).toBe('ana@y.com')
    expect((payload.text as string).length).toBe(20_000)
    expect(payload.attachments).toEqual([{ filename: 'a.pdf', contentType: 'application/pdf', size: 5 }])
    expect(buildEmailPayload(notice, null).subject).toBe('Hi')
  })
})

describe('inbound email: office address', () => {
  test('is bound to the trigger and parses back to the office route', () => {
    const address = officeEmailAddress('node-1', 'in.example.com', 'srv')
    const parsed = parseRecipient(address, 'in.example.com')!
    expect(parsed.path).toBe('office')
    expect(tagMatches('srv', 'office:node-1', parsed.tag)).toBe(true)
    expect(tagMatches('srv', 'office:node-2', parsed.tag)).toBe(false)
  })
})
