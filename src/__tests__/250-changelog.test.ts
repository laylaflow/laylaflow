import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import sitemap from '@/app/sitemap'
import { parseChangelog, visibleChangelog } from '@/lib/changelog'

const good = { id: 'a', date: '2026-11-22', title: 'T', category: 'new', summary: 'S' }

describe('changelog parsing', () => {
  test('keeps well formed entries and sorts newest first, same day in file order', () => {
    const out = parseChangelog({ entries: [
      { ...good, id: 'old', date: '2026-01-01' }, { ...good, id: 'x', date: '2026-11-22' }, { ...good, id: 'y', date: '2026-11-22' },
    ] })
    expect(out.map(e => e.id)).toEqual(['x', 'y', 'old'])
  })
  test('drops malformed entries instead of failing', () => {
    const out = parseChangelog({ entries: [
      good, good, null, 'x', { ...good, id: 'b', date: '2026-02-30' }, { ...good, id: 'c', date: '22/11/2026' },
      { ...good, id: 'd', category: 'huge' }, { ...good, id: 'e', title: '  ' }, { ...good, id: 'f', summary: 'x'.repeat(2001) }, { ...good, id: '' },
    ] })
    expect(out.map(e => e.id)).toEqual(['a'])
  })
  test('returns nothing for a broken file shape', () => {
    expect(parseChangelog(null)).toEqual([])
    expect(parseChangelog({})).toEqual([])
    expect(parseChangelog({ entries: 'no' })).toEqual([])
  })
  test('hides entries dated after today (UTC)', () => {
    const entries = parseChangelog({ entries: [{ ...good, id: 'now' }, { ...good, id: 'later', date: '2026-12-25' }] })
    expect(visibleChangelog(entries, new Date('2026-11-23T10:00:00Z')).map(e => e.id)).toEqual(['now'])
  })
})

describe('the shipped changelog', () => {
  test('every entry in the real file is valid', () => {
    const file = JSON.parse(readFileSync('content/changelog.json', 'utf8')) as { entries: unknown[] }
    expect(parseChangelog(file)).toHaveLength(file.entries.length)
  })
  test('is in the sitemap and the footer, and uses no dashes as punctuation', () => {
    expect(sitemap().some(e => e.url.endsWith('/changelog'))).toBe(true)
    expect(readFileSync('src/components/site/site-chrome.tsx', 'utf8')).toContain('href="/changelog"')
    for (const f of ['content/changelog.json', 'src/app/changelog/page.tsx', 'docs/CHANGELOG_POSTING.md']) expect(readFileSync(f, 'utf8')).not.toMatch(/—|–/)
  })
})
