import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { POST as submitFormRoute } from '@/app/api/forms/[path]/route'
import { checkRateLimit } from '@/services/rate-limiter'

const read = (p: string) => readFileSync(p, 'utf8')

describe('public form uploads are limited before the body is read', () => {
  test('a visitor over the file limit is refused without any of the upload being read', async () => {
    const ip = '203.0.113.77'
    const boundary = 'x'
    const send = async () => {
      let pulled = false
      const body = new ReadableStream<Uint8Array>({
        pull(controller) { pulled = true; controller.enqueue(new TextEncoder().encode(`--${boundary}--\r\n`)); controller.close() },
      }, { highWaterMark: 0 })
      const res = await submitFormRoute(new NextRequest('http://localhost/api/forms/limit-test-form', {
        method: 'POST', body, duplex: 'half',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-forwarded-for': ip },
      } as never), { params: Promise.resolve({ path: 'limit-test-form' }) })
      return { status: res.status, pulled }
    }
    // This visitor has already used the file allowance (5 a minute), so the next upload is refused up front.
    for (let i = 0; i < 5; i += 1) await checkRateLimit(`form:files:${ip}`, 5, 60_000)
    const refused = await send()
    expect(refused.status).toBe(429)
    expect(refused.pulled).toBe(false)
  })
})

describe('magic link', () => {
  test('never forwards the auth provider\'s error text to the caller', () => {
    const route = read('src/app/api/v1/auth/magic-link/route.ts')
    expect(route).not.toContain('success: false, error: result.error')
    expect(route).toContain('Magic link could not be sent')
  })
})

describe('MCP app registration and consent', () => {
  test('registration has a daily allowance per address on top of the per-minute limit', () => {
    const route = read('src/app/api/v1/oauth-server/register/route.ts')
    expect(route).toContain("'mcp-oauth-register-day'")
    expect(route).toContain('24 * 60 * 60_000')
  })
  test('the consent page tells the person the app is not verified and shows where it returns to', () => {
    const page = read('src/components/connect/authorize-assistant.tsx')
    expect(page).toContain('has not verified this app')
    expect(page).toContain('info.returnsTo')
  })
})
