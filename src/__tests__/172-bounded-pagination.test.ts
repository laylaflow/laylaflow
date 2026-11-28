import { describe, it, expect } from 'bun:test'
import fs from 'node:fs'
import { clampPageSize, clampPage, clampMaxRecords } from '@/services/connectors/pagination'

describe('clampPageSize', () => {
  it('keeps in-range sizes, clamps to the provider maximum and floors at 1', () => {
    expect(clampPageSize(30, { fallback: 30, max: 100 })).toBe(30)
    expect(clampPageSize(5000, { fallback: 30, max: 100 })).toBe(100)
    expect(clampPageSize(0, { fallback: 30, max: 100 })).toBe(1)
    expect(clampPageSize(-40, { fallback: 30, max: 100 })).toBe(1)
    expect(clampPageSize(7.9, { fallback: 30, max: 100 })).toBe(7)
  })
  it('junk and absent input fall back to the operation default, never to a raw wire value', () => {
    expect(clampPageSize(undefined, { fallback: 10, max: 100 })).toBe(10)
    expect(clampPageSize('abc', { fallback: 10, max: 100 })).toBe(10)
    expect(clampPageSize(Number.NaN, { fallback: 20, max: 100 })).toBe(20)
    expect(clampPageSize('60', { fallback: 10, max: 100 })).toBe(60)
  })
})

describe('clampPage and clampMaxRecords', () => {
  it('page numbers are integers >= 1; junk falls back to 1', () => {
    expect(clampPage(3)).toBe(3)
    expect(clampPage('12')).toBe(12)
    expect(clampPage(0)).toBe(1)
    expect(clampPage(-5)).toBe(1)
    expect(clampPage('junk')).toBe(1)
    expect(clampPage(4.9)).toBe(4)
  })
  it('total-record caps stay within the 10k bound', () => {
    expect(clampMaxRecords(500)).toBe(500)
    expect(clampMaxRecords(99_999)).toBe(10_000)
    expect(clampMaxRecords(0)).toBe(1)
    expect(clampMaxRecords('junk')).toBe(1)
  })
})

describe('list operation adoption contract', () => {
  // The single-page contract stays: a list operation returns one page plus
  // the provider's next cursor where it has one, and the workflow decides
  // whether to follow it. What changes is hardening: caller-supplied sizes
  // are clamped to the provider's documented bounds at the connector, so an
  // out-of-range or junk value can no longer reach the wire.
  it('every list operation with a caller-supplied size clamps it through the shared helpers', () => {
    const expectations: Array<[string, RegExp]> = [
      ['github.ts', /per_page: String\(clampPageSize\(per_page, \{ fallback: 30, max: 100 \}\)\)/],
      ['github.ts', /page: String\(clampPage\(page\)\)/],
      ['notion.ts', /if \(page_size\) body\.page_size = clampPageSize\(page_size, \{ fallback: 100, max: 100 \}\)/],
      ['stripe.ts', /limit: String\(clampPageSize\(limit, \{ fallback: 10, max: 100 \}\)\)/],
      ['hubspot.ts', /limit: String\(clampPageSize\(limit, \{ fallback: 10, max: 100 \}\)\)/],
      ['slack-extra.ts', /clampPageSize\(limit, \{ fallback: 100, max: 200 \}\)/],
      ['twilio.ts', /PageSize: String\(clampPageSize\(limit, \{ fallback: 20, max: 100 \}\)\)/],
      ['gmail-extra.ts', /maxResults: String\(clampPageSize\(max_results, \{ fallback: 10, max: 500 \}\)\)/],
      ['airtable.ts', /if \(max_records\) params\.set\('maxRecords', String\(clampMaxRecords\(max_records\)\)\)/],
    ]
    for (const [file, pattern] of expectations) {
      const src = fs.readFileSync(`src/services/connectors/${file}`, 'utf8')
      expect(pattern.test(src)).toBe(true)
    }
  })
  it('s3 keeps its inline bounded max_keys and no list operation loops pages internally', () => {
    const s3 = fs.readFileSync('src/services/connectors/s3.ts', 'utf8')
    expect(s3).toContain('Math.min(1000, Number(max_keys) || 100)')
    for (const file of ['github.ts', 'notion.ts', 'stripe.ts', 'hubspot.ts', 'slack-extra.ts', 'twilio.ts', 'gmail-extra.ts', 'airtable.ts']) {
      const src = fs.readFileSync(`src/services/connectors/${file}`, 'utf8')
      // Single-page contract: while loops over provider pages are forbidden in list operations.
      expect(src).not.toMatch(/while\s*\(/)
    }
  })
  it('cursor-based list operations surface the provider next cursor to the workflow', () => {
    const slack = fs.readFileSync('src/services/connectors/slack-extra.ts', 'utf8')
    expect(slack).toContain('hasMore: nextCursor !== undefined')
    const hubspot = fs.readFileSync('src/services/connectors/hubspot.ts', 'utf8')
    // An empty or missing cursor means there is no next page.
    expect(hubspot).toContain("typeof next.after === 'string' && next.after.length > 0 ? next.after : undefined")
  })
})
