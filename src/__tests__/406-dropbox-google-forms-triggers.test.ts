import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { SELF_MANAGED_TOKEN_MINTERS } from '@/services/event-triggers/self-managed-token'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import { dropboxFolderPath, parseDropboxCursor, parseDropboxEntries } from '@/services/event-triggers/providers/dropbox'
import { flattenFormAnswers, parseFormResponses } from '@/services/event-triggers/providers/google-forms'
import type { ConnectorContext } from '@/services/connectors/types'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const T = (iso: string) => Date.parse(iso)
const NOW = T('2026-12-19T12:00:00Z')
const SINCE = T('2026-12-19T10:00:00Z')
const ctx = (auth: Record<string, unknown>) => ({ auth: { type: 'oauth2', ...auth }, env: {} }) as unknown as ConnectorContext
const original = globalThis.fetch
beforeEach(() => { setSystemTime(new Date(NOW)) })
afterEach(() => { globalThis.fetch = original; setSystemTime() })
const mock = (respond: (url: string, body: Record<string, unknown>) => Response) => {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {}
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body })
    return respond(String(input), body)
  }) as unknown as typeof fetch
  return calls
}

describe('registration', () => {
  it('both are registered, in the picker, validated, and have token minters', () => {
    for (const id of ['dropbox', 'google_forms'] as const) {
      expect(EVENT_TRIGGER_PROVIDERS[id]).toBeDefined()
      expect(EVENT_TRIGGER_INTEGRATION_OPTIONS.some(option => option.id === id)).toBe(true)
      expect(SELF_MANAGED_TOKEN_MINTERS[id]).toBeDefined()
    }
    expect(INTEGRATION_EVENTS.dropbox).toBe('new_or_updated_file')
    expect(INTEGRATION_EVENTS.google_forms).toBe('new_response')
    expect(validateEventTriggerConfig('google_forms', {})).toHaveLength(1)
    expect(validateEventTriggerConfig('google_forms', { formId: '1FAIpQLSe_abcdefghij' })).toEqual([])
    expect(validateEventTriggerConfig('dropbox', {})).toEqual([])
    expect(validateEventTriggerConfig('dropbox', { path: 5 })).toHaveLength(1)
  })
})

describe('Dropbox', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.dropbox!
  const good = ctx({ accessToken: 'dbx_secret' })
  const file = (id: string, rev: string, modified: string, extra: Record<string, unknown> = {}) => ({ '.tag': 'file', id, name: `${id}.pdf`, path_display: `/In/${id}.pdf`, rev, size: 10, server_modified: modified, client_modified: modified, content_hash: 'h', ...extra })

  it('folder path normalising', () => {
    expect([dropboxFolderPath(undefined), dropboxFolderPath(''), dropboxFolderPath('/'), dropboxFolderPath('Clients/Inv/'), dropboxFolderPath(' //A// ')]).toEqual(['', '', '', '/Clients/Inv', '/A'])
  })

  it('keeps only files, one per version, oldest first, and skips folders and deletions', () => {
    const rows = parseDropboxEntries([file('id:b', 'r2', '2026-12-19T11:00:00Z'), file('id:a', 'r1', '2026-12-19T10:00:00Z'), { '.tag': 'folder', id: 'id:f', name: 'x' }, { '.tag': 'deleted', name: 'gone' }, file('id:a', 'r1', '2026-12-19T10:00:00Z'), { '.tag': 'file', name: 'no id' }, null])
    expect(rows.map(r => r.key)).toEqual(['id:a:r1', 'id:b:r2'])
    expect(rows[0].payload).toMatchObject({ id: 'id:a', name: 'id:a.pdf', pathDisplay: '/In/id:a.pdf', rev: 'r1', size: 10, contentHash: 'h' })
    expect(parseDropboxEntries('x')).toEqual([])
  })

  it('cursor parsing repairs garbage', () => {
    expect(parseDropboxCursor(null)).toBeNull()
    expect(parseDropboxCursor({ cursor: '' })).toBeNull()
    expect(parseDropboxCursor({ cursor: 'c', seen: ['a', 5] })).toEqual({ cursor: 'c', seen: ['a'] })
  })

  it('baseline asks Dropbox for the latest cursor for the folder and fires nothing', async () => {
    const calls = mock(() => json({ cursor: 'C0' }))
    const result = await provider.poll(good, { path: 'Clients/Inv' }, null)
    expect(result).toEqual({ events: [], nextCursor: { cursor: 'C0', seen: [] } })
    expect(calls[0].url).toBe('https://api.dropboxapi.com/2/files/list_folder/get_latest_cursor')
    expect(calls[0].body).toMatchObject({ path: '/Clients/Inv', recursive: true })
    expect(calls[0].headers.Authorization).toBe('Bearer dbx_secret')
  })

  it('delivers changes once and advances the cursor; a following poll with nothing new fires nothing', async () => {
    mock(() => json({ entries: [file('id:a', 'r1', '2026-12-19T10:30:00Z')], cursor: 'C1', has_more: false }))
    const first = await provider.poll(good, {}, { cursor: 'C0', seen: [] })
    expect(first.events.map(e => e.id)).toEqual(['id:a:r1'])
    expect(first.nextCursor).toEqual({ cursor: 'C1', seen: [] })
    expect(first.events[0].cursor).toEqual({ cursor: 'C1', seen: [] })
    mock(() => json({ entries: [], cursor: 'C2', has_more: false }))
    const second = await provider.poll(good, {}, first.nextCursor)
    expect(second).toEqual({ events: [], nextCursor: { cursor: 'C2', seen: [] } })
  })

  it('an edit (new revision) fires again', async () => {
    mock(() => json({ entries: [file('id:a', 'r2', '2026-12-19T11:00:00Z')], cursor: 'C2', has_more: false }))
    const result = await provider.poll(good, {}, { cursor: 'C1', seen: [] })
    expect(result.events.map(e => e.id)).toEqual(['id:a:r2'])
  })

  it('follows has_more across pages', async () => {
    let n = 0
    const calls = mock(() => json(n++ === 0 ? { entries: [file('id:a', 'r1', '2026-12-19T10:30:00Z')], cursor: 'CP', has_more: true } : { entries: [file('id:b', 'r1', '2026-12-19T10:40:00Z')], cursor: 'CQ', has_more: false }))
    const result = await provider.poll(good, {}, { cursor: 'C0', seen: [] })
    expect(result.events.map(e => e.id)).toEqual(['id:a:r1', 'id:b:r1'])
    expect(calls[1].body.cursor).toBe('CP')
    expect(result.nextCursor).toEqual({ cursor: 'CQ', seen: [] })
  })

  it('more than 25 changes: holds the cursor, remembers what was sent, and delivers the rest next poll', async () => {
    const entries = Array.from({ length: 30 }, (_, i) => file(`id:${String(i).padStart(2, '0')}`, 'r1', `2026-12-19T10:${String(i).padStart(2, '0')}:00Z`))
    mock(() => json({ entries, cursor: 'C1', has_more: false }))
    const first = await provider.poll(good, {}, { cursor: 'C0', seen: [] })
    expect(first.events).toHaveLength(25)
    expect(first.nextCursor).toMatchObject({ cursor: 'C0' })
    expect(first.events[24].cursor).toMatchObject({ cursor: 'C0' })
    const second = await provider.poll(good, {}, first.nextCursor)
    expect(second.events.map(e => e.id)).toEqual(entries.slice(25).map(e => `${e.id}:r1`))
    expect(second.nextCursor).toEqual({ cursor: 'C1', seen: [] })
  })

  it('a reset cursor re-baselines without firing; a missing folder is a clear permanent error', async () => {
    let step = 0
    mock(() => step++ === 0 ? json({ error_summary: 'reset/..' }, 409) : json({ cursor: 'FRESH' }))
    expect(await provider.poll(good, {}, { cursor: 'OLD', seen: [] })).toEqual({ events: [], nextCursor: { cursor: 'FRESH', seen: [] } })
    mock(() => json({ error_summary: 'path/not_found/..' }, 409))
    await expect(provider.poll(good, { path: '/Nope' }, null)).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('/Nope') })
  })

  it('classifies failures', async () => {
    await expect(provider.poll(ctx({}), {}, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 401))
    await expect(provider.poll(good, {}, { cursor: 'c', seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(good, {}, { cursor: 'c', seen: [] })).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 503))
    await expect(provider.poll(good, {}, { cursor: 'c', seen: [] })).rejects.toMatchObject({ kind: 'server' })
  })

  it('end to end: real refresh-token exchange, then the trigger', async () => {
    const calls = mock(url => url.includes('/oauth2/token') ? json({ access_token: 'dat' }) : json({ cursor: 'C0' }))
    const minted = await SELF_MANAGED_TOKEN_MINTERS.dropbox!(ctx({ clientId: 'id', clientSecret: 'sec', refreshToken: 'rt' }))
    expect(minted).toBe('dat')
    await provider.poll(ctx({ accessToken: String(minted) }), {}, null)
    expect(calls[1].headers.Authorization).toBe('Bearer dat')
  })
})

describe('Google Forms', () => {
  const provider = EVENT_TRIGGER_PROVIDERS.google_forms!
  const good = ctx({ accessToken: 'gf_secret' })
  const FORM = '1FAIpQLSe_abcdefghij'
  const answer = (...values: string[]) => ({ textAnswers: { answers: values.map(value => ({ value })) } })
  const response = (id: string, created: string, extra: Record<string, unknown> = {}) => ({ responseId: id, createTime: created, lastSubmittedTime: created, respondentEmail: 'r@x.test', answers: { q1: answer('Ada'), q2: answer('A', 'B') }, ...extra })

  it('flattens answers, skipping non-text answers', () => {
    expect(flattenFormAnswers({ q1: answer('Ada'), q2: answer('A', 'B'), q3: { fileUploadAnswers: { answers: [{ fileId: 'f' }] } }, q4: answer('') })).toEqual({ q1: 'Ada', q2: 'A, B' })
    expect(flattenFormAnswers(null)).toEqual({})
  })

  it('delivers responses created since the cursor, once, oldest first', () => {
    const events = parseFormResponses({ responses: [response('r3', '2026-12-19T11:00:00Z'), response('r2', '2026-12-19T10:30:00Z'), response('r1', '2026-12-19T09:00:00Z'), response('r5', '2026-12-19T10:00:00Z'), { createTime: '2026-12-19T11:30:00Z' }] }, { since: SINCE, seen: ['r5'] })
    expect(events.map(e => e.id)).toEqual(['r2', 'r3'])
    expect(events[0].payload).toMatchObject({ responseId: 'r2', respondentEmail: 'r@x.test', answers: { q1: 'Ada', q2: 'A, B' } })
    for (const body of [{}, null, 'x', { responses: 'x' }]) expect(parseFormResponses(body, { since: 0, seen: [] })).toEqual([])
  })

  it('needs a valid formId before anything else, and baselines without a call', async () => {
    const calls = mock(() => json({}))
    await expect(provider.poll(good, {}, null)).rejects.toMatchObject({ kind: 'permanent' })
    await expect(provider.poll(good, { formId: 'bad id/../x' }, null)).rejects.toMatchObject({ kind: 'permanent' })
    expect((await provider.poll(good, { formId: FORM }, null)).events).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it('looks back a day with a timestamp filter, pages, and keeps the token in the header', async () => {
    let n = 0
    const calls = mock(() => json(n++ === 0 ? { responses: [response('r1', '2026-12-19T10:30:00Z')], nextPageToken: 'NEXT' } : { responses: [response('r2', '2026-12-19T11:00:00Z')] }))
    const result = await provider.poll(good, { formId: FORM }, { since: SINCE, seen: [] })
    const url = new URL(calls[0].url)
    expect(url.origin + url.pathname).toBe(`https://forms.googleapis.com/v1/forms/${FORM}/responses`)
    expect(url.searchParams.get('filter')).toBe('timestamp >= 2026-12-18T10:00:00.000Z')
    expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('NEXT')
    expect(calls[0].headers.Authorization).toBe('Bearer gf_secret')
    expect(calls[0].url).not.toContain('gf_secret')
    expect(result.events.map(e => e.id)).toEqual(['r1', 'r2'])
  })

  it('classifies failures, with a plain message for a missing form', async () => {
    await expect(provider.poll(ctx({}), { formId: FORM }, null)).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 404))
    await expect(provider.poll(good, { formId: FORM }, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'permanent', message: expect.stringContaining('not found') })
    mock(() => json({}, 401))
    await expect(provider.poll(good, { formId: FORM }, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'auth' })
    mock(() => json({}, 429))
    await expect(provider.poll(good, { formId: FORM }, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'rate_limited' })
    mock(() => json({}, 500))
    await expect(provider.poll(good, { formId: FORM }, { since: SINCE, seen: [] })).rejects.toMatchObject({ kind: 'server' })
  })

  it('end to end: real refresh-token exchange, then a response fires', async () => {
    const calls = mock(url => url.startsWith('https://oauth2.googleapis.com/token') ? json({ access_token: 'gat' }) : json({ responses: [response('r9', '2026-12-19T11:00:00Z')] }))
    const minted = await SELF_MANAGED_TOKEN_MINTERS.google_forms!(ctx({ clientId: 'id', clientSecret: 'sec', refreshToken: 'rt' }))
    expect(minted).toBe('gat')
    const result = await provider.poll(ctx({ accessToken: String(minted) }), { formId: FORM }, { since: SINCE, seen: [] })
    expect(calls[1].headers.Authorization).toBe('Bearer gat')
    expect(result.events.map(e => e.id)).toEqual(['r9'])
  })
})
