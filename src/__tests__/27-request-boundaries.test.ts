import { describe, expect, it } from 'bun:test'
import { readBoundedData, readBoundedJson, readBoundedRequestJson } from '@/services/http-utils'

describe('bounded JSON request parsing', () => {
  it('parses a bounded JSON object', async () => {
    const request = new Request('https://flowpilot.test/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'hello' }),
    })
    await expect(readBoundedRequestJson(request, 1024)).resolves.toEqual({ query: 'hello' })
  })

  it('rejects an oversized body while reading the stream', async () => {
    const request = new Request('https://flowpilot.test/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload: 'x'.repeat(1024) }),
    })
    await expect(readBoundedRequestJson(request, 64)).rejects.toThrow(/size limit/i)
  })

  it('rejects JSON arrays and primitives when an object is required', async () => {
    const request = new Request('https://flowpilot.test/api', { method: 'POST', body: '[1,2,3]' })
    await expect(readBoundedRequestJson(request, 1024)).rejects.toThrow(/JSON object/i)
  })

  it('handles empty and plain-text REST responses without buffering unbounded bodies', async () => {
    await expect(readBoundedJson(new Response(null, { status: 204 }))).resolves.toEqual({})
    await expect(readBoundedData(new Response('accepted', { headers: { 'content-type': 'text/plain' } }))).resolves.toBe('accepted')
    await expect(readBoundedData(new Response(JSON.stringify({ ok: true })))).resolves.toEqual({ ok: true })
  })
})
