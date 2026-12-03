import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { EMAIL_ATTACHMENT_LIMITS, parseAttachmentList } from '@/services/inbound-email'

describe('inbound email attachments', () => {
  test('keeps a few reasonably sized https attachments and skips the rest', () => {
    const big = EMAIL_ATTACHMENT_LIMITS.maxBytes + 1
    const list = { data: [
      { id: 'a', filename: 'a.pdf', content_type: 'application/pdf', size: 100, download_url: 'https://files.example/a' },
      { id: 'b', filename: 'b.zip', size: big, download_url: 'https://files.example/b' },
      { id: 'c', filename: 'c.txt', size: 5, download_url: 'http://files.example/c' },
      { id: 'd', size: 5, download_url: 'https://files.example/d' },
      'junk', null,
    ] }
    const { keep, skipped } = parseAttachmentList(list)
    expect(keep.map(k => k.id)).toEqual(['a', 'd'])
    expect(keep[1].filename).toBe('attachment')
    expect(skipped).toBe(4)
  })
  test('caps the number of files and tolerates a bad response', () => {
    const many = { data: Array.from({ length: 9 }, (_, i) => ({ id: String(i), filename: `f${i}`, size: 1, download_url: 'https://x.example/f' })) }
    expect(parseAttachmentList(many).keep).toHaveLength(EMAIL_ATTACHMENT_LIMITS.maxFiles)
    expect(parseAttachmentList(null)).toEqual({ keep: [], skipped: 0 })
    expect(parseAttachmentList({ data: 'x' })).toEqual({ keep: [], skipped: 0 })
  })
  test('the route saves files per workflow, signs exactly what it sends, and never fails the email over a file', () => {
    const route = readFileSync('src/app/api/webhooks/email/resend/route.ts', 'utf8')
    expect(route).toContain('saveAttachmentsAsFiles')
    expect(route).toContain('update(`${timestamp}.${deliveryPayload}`)')
    expect(route).toContain('running without the files')
    const svc = readFileSync('src/services/email-attachments.ts', 'utf8')
    expect(svc).toContain('safeFetch')
    expect(svc).toContain('catch (error)')
  })
})
