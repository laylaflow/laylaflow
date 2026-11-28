import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { applyQueryParams, encodeRequestBody, shapeResponse, readBodyType, readResponseFormat, objectFromPairs, pairsFromObject } from '@/lib/http-request-options'

describe('query parameters', () => {
  it('adds them and keeps the ones already in the URL', () => {
    expect(applyQueryParams('https://api.example.com/items?page=1', { limit: 5, active: true, q: 'a b' })).toEqual({ ok: true, url: 'https://api.example.com/items?page=1&limit=5&active=true&q=a+b' })
  })
  it('leaves the URL alone when there are none', () => {
    expect(applyQueryParams('https://x.example/a', undefined)).toEqual({ ok: true, url: 'https://x.example/a' })
    expect(applyQueryParams('https://x.example/a', {})).toEqual({ ok: true, url: 'https://x.example/a' })
  })
  it('skips blank names and rejects objects, lists and bad URLs', () => {
    expect(applyQueryParams('https://x.example/a', { '': 'x', ok: '1' })).toEqual({ ok: true, url: 'https://x.example/a?ok=1' })
    expect(applyQueryParams('https://x.example/a', { a: { b: 1 } }).ok).toBe(false)
    expect(applyQueryParams('https://x.example/a', ['x']).ok).toBe(false)
    expect(applyQueryParams('not a url', { a: '1' }).ok).toBe(false)
  })
  it('caps the count', () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, '1']))
    expect(applyQueryParams('https://x.example/a', many).ok).toBe(false)
  })
})

describe('body types', () => {
  it('json keeps the old behaviour', () => {
    expect(encodeRequestBody('{"a":1}', 'json')).toEqual({ ok: true, body: '{"a":1}' })
    expect(encodeRequestBody({ a: 1 }, 'json')).toEqual({ ok: true, body: '{"a":1}', contentType: 'application/json' })
    expect(encodeRequestBody('', 'json')).toEqual({ ok: true, body: undefined })
  })
  it('form encodes name=value pairs from an object or JSON text', () => {
    expect(encodeRequestBody('{"name":"Ana","n":2}', 'form')).toEqual({ ok: true, body: 'name=Ana&n=2', contentType: 'application/x-www-form-urlencoded' })
    expect(encodeRequestBody({ q: 'a&b' }, 'form')).toMatchObject({ body: 'q=a%26b' })
    expect(encodeRequestBody('not json', 'form').ok).toBe(false)
    expect(encodeRequestBody({ a: { b: 1 } }, 'form').ok).toBe(false)
  })
  it('text is sent as written', () => {
    expect(encodeRequestBody('hello', 'text')).toEqual({ ok: true, body: 'hello', contentType: 'text/plain; charset=utf-8' })
  })
  it('unknown values fall back to the defaults', () => {
    expect(readBodyType('xml')).toBe('json')
    expect(readResponseFormat('xml')).toBe('auto')
  })
})

describe('response format', () => {
  it('auto returns JSON when it is JSON, text otherwise', () => {
    expect(shapeResponse('{"a":1}', 'auto')).toEqual({ ok: true, data: { a: 1 } })
    expect(shapeResponse('<html>', 'auto')).toEqual({ ok: true, data: '<html>' })
  })
  it('json insists and text never parses', () => {
    expect(shapeResponse('<html>', 'json').ok).toBe(false)
    expect(shapeResponse('{"a":1}', 'text')).toEqual({ ok: true, data: '{"a":1}' })
  })
})

describe('key/value editor helpers', () => {
  it('round-trips and drops unnamed rows', () => {
    expect(pairsFromObject({ a: '1', b: 2 })).toEqual([['a', '1'], ['b', '2']])
    expect(objectFromPairs([['a', '1'], ['', 'x'], [' b ', '2']])).toEqual({ a: '1', b: '2' })
    expect(pairsFromObject(null)).toEqual([])
  })
})

describe('wiring', () => {
  const http = readFileSync('src/services/node-executors/http.ts', 'utf8')
  const panel = readFileSync('src/components/canvas/property-panel.tsx', 'utf8')
  it('the runner applies query, body type and response format before its safety check', () => {
    expect(http.indexOf('applyQueryParams')).toBeLessThan(http.indexOf('assertSafeOutboundUrl(String(url)'))
    expect(http).toContain('readBodyType(')
    expect(http).toContain('readResponseFormat(')
  })
  it('the editor offers headers, query, body type, response and timeout', () => {
    for (const id of ['http-query', 'http-headers']) expect(panel).toContain(id)
    expect(panel).toContain('Body type')
    expect(panel).toContain('Timeout (seconds')
  })
})
