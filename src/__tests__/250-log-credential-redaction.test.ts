import { describe, expect, test } from 'bun:test'
import { errorSuffix, redactUrlCredentials } from '@/lib/logger'

describe('redactUrlCredentials', () => {
  test('hides the password in connection strings but keeps the user and host', () => {
    expect(redactUrlCredentials('connect to redis://default:s3cret@redis.example.com:6379 failed')).toBe('connect to redis://default:***@redis.example.com:6379 failed')
    expect(redactUrlCredentials('postgres://app:p@ss/word@db.host/x')).toBe('postgres://app:***@db.host/x')
  })

  test('a password that holds a stray quote is hidden too', () => {
    expect(redactUrlCredentials('Invalid URL: redis://default:"abc@host:6379')).toBe('Invalid URL: redis://default:***@host:6379')
  })

  test('leaves ordinary text and credential-free URLs alone', () => {
    for (const text of ['https://laylaflow.up.railway.app/api/v1/live', 'redis://host:6379', 'WRONGPASS invalid username-password pair', '']) {
      expect(redactUrlCredentials(text)).toBe(text)
    }
  })

  test('error text added to a log line is scrubbed', () => {
    expect(errorSuffix({ error: { code: 'ECONNREFUSED', message: 'redis://default:topsecret@h:1 refused' } })).toBe(' (ECONNREFUSED: redis://default:***@h:1 refused)')
  })
})
