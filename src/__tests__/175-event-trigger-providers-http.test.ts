// Event trigger providers against REAL response shapes (fetch mocked).
// 174 tests the parsers with fixtures; this file pins the wire behaviour that
// fixtures hid: Gmail's list endpoint returns ids only, and a 403 can mean
// "slow down" rather than "bad credential".

import { describe, it, expect, afterEach } from 'bun:test'
import { gmailEventTriggerProvider } from '@/services/event-triggers/providers/gmail'
import { githubEventTriggerProvider } from '@/services/event-triggers/providers/github'
import { googleSheetsEventTriggerProvider } from '@/services/event-triggers/providers/google-sheets'
import { EventTriggerPollError } from '@/services/event-triggers/types'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const ctx = { auth: { type: 'oauth2' as const, accessToken: 'tok' }, env: {} }
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

describe('gmail provider over the wire', () => {
  it('lists ids only, then fetches metadata per new id — and delivers the events', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/messages?')) return json({ messages: [{ id: 'm2', threadId: 't2' }, { id: 'm1', threadId: 't1' }] })
      const id = url.includes('/m2') ? 'm2' : 'm1'
      return json({
        id, threadId: `t-${id}`, internalDate: id === 'm1' ? '1700000001000' : '1700000002000', snippet: `snip ${id}`, labelIds: ['INBOX'],
        payload: { headers: [{ name: 'Subject', value: `Subject ${id}` }, { name: 'From', value: 'a@b.c' }] },
      })
    }) as unknown as typeof fetch

    const result = await gmailEventTriggerProvider.poll(ctx, { query: 'is:unread' }, { at: 1700000000000, ids: [] })
    expect(result.events.map(e => e.id)).toEqual(['m1', 'm2'])
    expect(result.events[0].payload.subject).toBe('Subject m1')
    expect(result.nextCursor).toEqual({ at: 1700000002000, ids: ['m2'] })
    const listUrl = decodeURIComponent(urls[0])
    expect(listUrl).toContain('is:unread')
    expect(listUrl).toContain('after:1700000000')
  })

  it('does not re-fetch ids already delivered at the cursor millisecond, and skips a message deleted mid-poll', async () => {
    const fetched: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/messages?')) return json({ messages: [{ id: 'done', threadId: 't' }, { id: 'gone', threadId: 't' }] })
      fetched.push(url)
      return json({ error: { code: 404 } }, 404)
    }) as unknown as typeof fetch
    const result = await gmailEventTriggerProvider.poll(ctx, {}, { at: 1700000000000, ids: ['done'] })
    expect(fetched).toHaveLength(1)
    expect(fetched[0]).toContain('/gone')
    expect(result.events).toHaveLength(0)
  })

  it('a 403 that is rate limiting backs off; a plain 403 is an auth failure', async () => {
    globalThis.fetch = (async () => json({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }, 403)) as unknown as typeof fetch
    await expect(gmailEventTriggerProvider.poll(ctx, {}, { at: 1, ids: [] })).rejects.toMatchObject({ kind: 'rate_limited' })
    globalThis.fetch = (async () => json({ error: { message: 'Insufficient Permission' } }, 403)) as unknown as typeof fetch
    await expect(gmailEventTriggerProvider.poll(ctx, {}, { at: 1, ids: [] })).rejects.toMatchObject({ kind: 'auth' })
  })
})

describe('bursts bigger than one page', () => {
  it('Gmail pages the id list to its end and fetches the OLDEST unseen ids, so a burst never skips the oldest', async () => {
    const fetched: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/messages?')) {
        const second = url.includes('pageToken=p2')
        // newest first: page 1 = m149..m50, page 2 = m49..m0
        const ids = second ? Array.from({ length: 50 }, (_, i) => 49 - i) : Array.from({ length: 100 }, (_, i) => 149 - i)
        return json({ messages: ids.map(n => ({ id: `m${n}`, threadId: 't' })), ...(second ? {} : { nextPageToken: 'p2' }) })
      }
      const id = /\/messages\/(m\d+)/.exec(url)?.[1] ?? ''
      fetched.push(id)
      return json({ id, internalDate: String(1700000000000 + Number(id.slice(1)) * 1000), payload: { headers: [] } })
    }) as unknown as typeof fetch
    const result = await gmailEventTriggerProvider.poll(ctx, {}, { at: 1699999999000, ids: [] })
    expect(fetched).toHaveLength(100)
    expect(fetched).toContain('m0')
    expect(fetched).not.toContain('m149')
    expect(result.events).toHaveLength(25)
    expect(result.events[0].id).toBe('m0')
  })

  it('GitHub asks oldest-created first and pages past old issues that were merely updated', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('&page=1&')) {
        return json(Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: 'old', created_at: '2020-01-01T00:00:00Z', user: { login: 'u' }, labels: [], html_url: 'x', body: '' })))
      }
      return json([{ number: 500, title: 'brand new', created_at: '2026-11-19T07:00:00Z', user: { login: 'u' }, labels: [], html_url: 'x', body: '' }])
    }) as unknown as typeof fetch
    const result = await githubEventTriggerProvider.poll(ctx, { repo: 'o/r' }, { at: Date.parse('2026-11-19T00:00:00Z'), ids: [] })
    expect(urls).toHaveLength(2)
    expect(urls[0]).toContain('direction=asc')
    expect(result.events.map(e => e.id)).toEqual(['500'])
  })
})

describe('github and sheets status mapping', () => {
  it('GitHub 403 with an exhausted rate limit is rate_limited, not auth', async () => {
    globalThis.fetch = (async () => json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0' })) as unknown as typeof fetch
    const error = await githubEventTriggerProvider.poll(ctx, { repo: 'o/r' }, { at: 1, ids: [] }).catch(e => e)
    expect(error).toBeInstanceOf(EventTriggerPollError)
    expect(error.kind).toBe('rate_limited')
  })

  it('GitHub 404 is permanent and 401 is auth', async () => {
    globalThis.fetch = (async () => json({}, 404)) as unknown as typeof fetch
    await expect(githubEventTriggerProvider.poll(ctx, { repo: 'o/r' }, { at: 1, ids: [] })).rejects.toMatchObject({ kind: 'permanent' })
    globalThis.fetch = (async () => json({}, 401)) as unknown as typeof fetch
    await expect(githubEventTriggerProvider.poll(ctx, { repo: 'o/r' }, { at: 1, ids: [] })).rejects.toMatchObject({ kind: 'auth' })
  })

  it('Sheets delivers new rows through the shared parser and 429 backs off', async () => {
    globalThis.fetch = (async () => json({ values: [['h'], ['r1'], ['r2']] })) as unknown as typeof fetch
    const result = await googleSheetsEventTriggerProvider.poll(ctx, { spreadsheetId: 'abcdefghij1', headerRow: true }, { rowsSeen: 1 })
    expect(result.events.map(e => e.id)).toEqual(['row-3'])
    expect(result.nextCursor).toEqual({ rowsSeen: 2 })
    globalThis.fetch = (async () => json({}, 429)) as unknown as typeof fetch
    await expect(googleSheetsEventTriggerProvider.poll(ctx, { spreadsheetId: 'abcdefghij1' }, { rowsSeen: 0 })).rejects.toMatchObject({ kind: 'rate_limited' })
  })
})
