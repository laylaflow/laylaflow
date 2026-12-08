import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { findUnsafeHeaderField } from '@/lib/mime-headers'

describe('email header injection guard', () => {
  it('flags CR/LF and other line separators in any header field', () => {
    expect(findUnsafeHeaderField({ to: 'a@x.com\r\nBcc: victim@y.com' })).toBe('to')
    expect(findUnsafeHeaderField({ to: 'a@x.com', cc: ['b@x.com', 'c@x.com\nBcc: z@y.com'] })).toBe('cc')
    expect(findUnsafeHeaderField({ replyTo: 'a@x.com\u2028Bcc: z@y.com' })).toBe('replyTo')
    expect(findUnsafeHeaderField({ from: 'me\0' })).toBe('from')
  })

  it('accepts normal addresses, lists and empty fields', () => {
    expect(findUnsafeHeaderField({ to: 'a@x.com', cc: ['b@x.com', 'Name <c@x.com>'], bcc: undefined, replyTo: null })).toBeNull()
  })

  it('gmail_send validates header fields before it builds or sends the message', () => {
    // Source contract (same style as the other hardening tests): loading the
    // executor registry here would need a global module mock that leaks into
    // other test files.
    const source = readFileSync(join(import.meta.dir, '../services/node-executors/integrations.ts'), 'utf8')
    const gmailStart = source.indexOf("type: 'gmail_send'")
    const guard = source.indexOf('findUnsafeHeaderField({', gmailStart)
    const build = source.indexOf('Build RFC 5322 MIME message', gmailStart)
    const send = source.indexOf('gmail.googleapis.com/gmail/v1/users/me/messages/send', gmailStart)
    expect(gmailStart).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(gmailStart)
    expect(guard).toBeLessThan(build)
    expect(build).toBeLessThan(send)
    const guarded = source.slice(guard, build)
    for (const field of ['to', 'cc', 'bcc', 'replyTo', 'from']) expect(guarded).toContain(field)
    expect(guarded).toContain("code: 'INVALID_EMAIL_HEADER'")
    expect(guarded).toContain('retryable: false')
  })
})
