import { describe, it, expect, test } from 'bun:test'
import { errorSuffix } from '@/lib/logger'

describe('errorSuffix', () => {
  it('puts the error code and message in the log line', () => {
    expect(errorSuffix({ error: { code: 'PGRST301', message: 'JWT invalid' } })).toBe(' (PGRST301: JWT invalid)')
  })
  it('works for Error objects under err', () => {
    expect(errorSuffix({ err: new Error('fetch failed') })).toBe(' (fetch failed)')
  })
  it('adds nothing without an error object', () => {
    expect(errorSuffix({ a: 1 })).toBe('')
    expect(errorSuffix(null)).toBe('')
    expect(errorSuffix({ error: 'text' })).toBe('')
  })
  it('keeps the suffix short and on one line', () => {
    const out = errorSuffix({ error: { message: 'a\nb ' + 'x'.repeat(1000) } })
    expect(out.includes('\n')).toBe(false)
    expect(out.length).toBeLessThan(330)
  })
})


test('error suffix redacts authorization headers and provider token strings', () => {
  const out = errorSuffix({ err: new Error('Authorization: Bearer do-not-log-this-token sk-proj-abcdefghijklmnopqrstuvwxyz') })
  expect(out).not.toContain('do-not-log-this-token')
  expect(out).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz')
  expect(out).toContain('[REDACTED]')
})
