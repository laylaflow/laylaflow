import { describe, expect, test } from 'bun:test'
import { sanitizeErrorMessage } from '@/lib/redaction'

describe('sanitizeErrorMessage', () => {
  test('redacts labelled credentials', () => {
    const out = sanitizeErrorMessage('failed: Authorization: Bearer abc.def.ghi-JKL via https://x.test/?api_key=SUPERSECRET123&b=1 password=hunter2')
    expect(out).not.toContain('abc.def.ghi-JKL')
    expect(out).not.toContain('SUPERSECRET123')
    expect(out).not.toContain('hunter2')
    expect(out).toContain('failed')
  })

  test('redacts provider keys that appear without a label', () => {
    const keys = [
      'sk-live-abcdefghijklmnop1234',
      'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv',
      'sk-proj-AbCdEfGhIjKlMnOpQrStUv_123',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'github_pat_11ABCDEFG0abcdefghijklmnopqrstuv',
      'xoxb-1234567890-abcdefghij',
      'AIzaSyA1234567890abcdefghijklmnopqrstuv',
      'AKIAIOSFODNN7EXAMPLE',
    ]
    for (const key of keys) {
      const out = sanitizeErrorMessage(`Upstream rejected ${key} for this request`)
      expect(out).not.toContain(key)
      expect(out).toContain('[REDACTED]')
      expect(out).toContain('for this request')
    }
  })

  test('leaves ordinary words and identifiers alone', () => {
    for (const text of [
      'Disk-based storage failed: task-management-service risk-assessment-framework timed out',
      'Request req_01ABCDEF failed with status 500 for workflow wf-2026-11-07',
      'Invalid email address: user@example.com',
      'sk-short is too short to be a key',
    ]) {
      expect(sanitizeErrorMessage(text)).toBe(text)
    }
  })

  test('still truncates long messages', () => {
    expect(sanitizeErrorMessage('x'.repeat(5000)).length).toBe(1000)
  })
})
