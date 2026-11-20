// End-to-end tests for the additional event-trigger providers added in the
// third wave (Notion, ClickUp, Trello, Mailchimp, Klaviyo, ConvertKit,
// Intercom, Box).
//
// Each test:
// 1. Confirms the provider is registered in EVENT_TRIGGER_PROVIDERS and emits
//    the expected event.
// 2. Runs the provider's parse function against a recorded fixture — no
//    network — and asserts the parsed events carry the right payload shape,
//    the right id, and a sensible cursor.
// 3. Confirms validateEventTriggerConfig accepts a sane config and rejects
//    a broken one.
// 4. Runs the provider end-to-end through a fake fetch and the real poller's
//    ConnectorContext — same path production uses.
import { describe, expect, it, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseNotionPagesResponse } from '@/services/event-triggers/providers/notion'
import { parseClickUpTasksResponse } from '@/services/event-triggers/providers/clickup'
import { parseTrelloCardsResponse } from '@/services/event-triggers/providers/trello'
import { parseMailchimpMembersResponse } from '@/services/event-triggers/providers/mailchimp'
import { parseKlaviyoProfilesResponse } from '@/services/event-triggers/providers/klaviyo'
import { parseConvertKitSubscribersResponse } from '@/services/event-triggers/providers/convertkit'
import { parseIntercomConversationsResponse } from '@/services/event-triggers/providers/intercom'
import { parseBoxFilesResponse } from '@/services/event-triggers/providers/box'
import type { ConnectorContext } from '@/services/connectors/types'

// ── Provider registration ──────────────────────────────────────────────

describe('event-trigger providers for the additional connectors are registered', () => {
  const expected = ['notion', 'clickup', 'trello', 'mailchimp', 'klaviyo', 'convertkit', 'intercom', 'box'] as const
  for (const key of expected) {
    it(`${key} is registered in EVENT_TRIGGER_PROVIDERS`, () => {
      expect(EVENT_TRIGGER_PROVIDERS[key]).toBeDefined()
    })
    it(`${key} emits its declared event`, () => {
      expect(INTEGRATION_EVENTS[key]).toBeDefined()
    })
  }
})

// ── Parsers against recorded fixtures (no network) ─────────────────────

describe('event-trigger provider parsers against recorded fixtures', () => {
  it('Notion: parses two new pages with titles and parent info', () => {
    const body = {
      results: [
        {
          object: 'page',
          id: 'page-uuid-1',
          url: 'https://notion.so/page-1',
          created_time: '2023-01-01T00:00:01.000Z',
          last_edited_time: '2023-01-01T00:00:01.000Z',
          created_by: { id: 'user-1' },
          parent: { type: 'database_id', database_id: 'db-1' },
          properties: { 'Title': { type: 'title', title: [{ plain_text: 'Hello' }] } },
        },
        {
          object: 'page',
          id: 'page-uuid-2',
          url: 'https://notion.so/page-2',
          created_time: '2023-01-01T00:00:02.000Z',
          last_edited_time: '2023-01-01T00:00:02.000Z',
          created_by: { id: 'user-2' },
          parent: { type: 'page_id', page_id: 'page-uuid-parent' },
          properties: { 'Name': { type: 'title', title: [{ plain_text: 'World' }] } },
        },
        {
          object: 'database', // should be filtered out
          id: 'db-uuid',
          created_time: '2023-01-01T00:00:03.000Z',
        },
      ],
    }
    const { events } = parseNotionPagesResponse(body, { lastCreatedAt: Date.parse('2023-01-01T00:00:00.000Z'), lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('page-uuid-1')
    expect(events[0].payload.title).toBe('Hello')
    expect(events[0].payload.parentId).toBe('db-1')
    expect((events[0].cursor as { lastCreatedAt: number; lastId: string }).lastId).toBe('page-uuid-1')
    expect(events[1].payload.title).toBe('World')
    expect(events[1].payload.parentType).toBe('page_id')
  })

  it('ClickUp: parses two new tasks with status and assignees', () => {
    const body = {
      tasks: [
        { id: '1001', name: 'Task A', status: { status: 'to do', color: '#888' }, assignees: [{ id: 5, username: 'alice' }], due_date: '1700000000000', url: 'https://app.clickup.com/t/1001', date_created: '1700000000000' },
        { id: '1002', name: 'Task B', status: { status: 'in progress', color: '#f00' }, assignees: [], due_date: '1700000010000', url: 'https://app.clickup.com/t/1002', date_created: '1700000010000' },
      ],
    }
    const { events } = parseClickUpTasksResponse(body, { lastId: '1000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1001')
    expect(events[0].payload.name).toBe('Task A')
    expect(events[0].payload.status).toBe('to do')
    expect((events[0].payload.assignees as Array<{ id: number | null; username: string }>)[0].username).toBe('alice')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('1001')
  })

  it('Trello: parses two new cards with labels', () => {
    const body = [
      { id: 'abc123def456ghi789jkl012', name: 'Card A', shortUrl: 'https://trello.com/c/A', url: 'https://trello.com/c/A/1-card-a', idList: 'list-1', idBoard: 'board-1', due: null, closed: false, labels: [{ id: 'lbl-1', name: 'bug', color: 'red' }] },
      { id: 'abc123def456ghi789jkl013', name: 'Card B', shortUrl: 'https://trello.com/c/B', url: 'https://trello.com/c/B/2-card-b', idList: 'list-1', idBoard: 'board-1', due: '2023-01-15T00:00:00.000Z', closed: false, labels: [] },
    ]
    const { events } = parseTrelloCardsResponse(body, { lastId: 'abc123def456ghi789jkl011' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('abc123def456ghi789jkl012')
    expect(events[0].payload.name).toBe('Card A')
    expect((events[0].payload.labels as Array<{ color: string }>)[0].color).toBe('red')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('abc123def456ghi789jkl012')
  })

  it('Mailchimp: parses two new list members', () => {
    const body = {
      members: [
        { id: 'mem-1', email_address: 'new@example.com', list_id: 'list-1', status: 'subscribed', timestamp_signup: '2023-01-01T00:00:01Z', timestamp_opt: '2023-01-01T00:00:01Z', last_changed: '2023-01-01T00:00:01Z', merge_fields: { FNAME: 'Sam', LNAME: 'Lee' } },
        { id: 'mem-2', email_address: 'newer@example.com', list_id: 'list-1', status: 'pending', timestamp_signup: '2023-01-01T00:00:02Z', timestamp_opt: '2023-01-01T00:00:02Z', last_changed: '2023-01-01T00:00:02Z', merge_fields: {} },
      ],
    }
    const { events } = parseMailchimpMembersResponse(body, { lastChangedMs: Date.parse('2023-01-01T00:00:00Z') })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('mem-1')
    expect(events[0].payload.emailAddress).toBe('new@example.com')
    expect((events[0].payload.mergeFields as Record<string, string>).FNAME).toBe('Sam')
    expect((events[0].cursor as { lastChangedMs: number }).lastChangedMs).toBe(Date.parse('2023-01-01T00:00:01Z'))
  })

  it('Klaviyo: parses two new profiles', () => {
    const body = {
      data: [
        { id: 'profile-1', type: 'profile', attributes: { email: 'a@example.com', first_name: 'A', last_name: 'B', created: '2023-01-01T00:00:01Z' } },
        { id: 'profile-2', type: 'profile', attributes: { email: 'b@example.com', first_name: 'C', last_name: 'D', created: '2023-01-01T00:00:02Z' } },
      ],
    }
    const { events } = parseKlaviyoProfilesResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].payload.email).toBe('a@example.com')
    expect(events[0].payload.firstName).toBe('A')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('profile-1')
  })

  it('ConvertKit: parses two new subscribers', () => {
    const body = {
      subscribers: [
        { id: 1001, email_address: 'new@example.com', first_name: 'Sam', state: 'active', created_at: '2023-01-01T00:00:01Z' },
        { id: 1002, email_address: 'newer@example.com', first_name: 'Pat', state: 'active', created_at: '2023-01-01T00:00:02Z' },
      ],
    }
    const { events } = parseConvertKitSubscribersResponse(body, { lastId: '1000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1001')
    expect(events[0].payload.emailAddress).toBe('new@example.com')
    expect(events[0].payload.firstName).toBe('Sam')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('1001')
  })

  it('Intercom: parses two new conversations', () => {
    const body = {
      conversations: [
        { id: '101', state: 'open', created_at: 1700000000, updated_at: 1700000000, contacts: { id: 'contact-1' }, source: { type: 'conversation', delivered_as: 'customer_initiated' } },
        { id: '102', state: 'open', created_at: 1700000010, updated_at: 1700000010, contacts: { id: 'contact-2' }, source: { type: 'conversation', delivered_as: 'admin_initiated' } },
      ],
    }
    const { events } = parseIntercomConversationsResponse(body, { lastId: '100' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('101')
    expect(events[0].payload.contactId).toBe('contact-1')
    expect(events[0].payload.channel).toBe('customer_initiated')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('101')
  })

  it('Box: parses two new files in a folder', () => {
    const body = {
      entries: [
        { type: 'file', id: '1001', name: 'report.pdf', size: 12345, modified_at: '2023-01-01T00:00:01Z', etag: 'abc' },
        { type: 'file', id: '1002', name: 'image.png', size: 67890, modified_at: '2023-01-01T00:00:02Z', etag: 'def' },
        { type: 'folder', id: '2001', name: 'Subfolder', modified_at: '2023-01-01T00:00:03Z' }, // should be filtered
      ],
    }
    const { events } = parseBoxFilesResponse(body, { lastId: '1000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1001')
    expect(events[0].payload.name).toBe('report.pdf')
    expect(events[0].payload.size).toBe(12345)
    expect((events[0].cursor as { lastId: string }).lastId).toBe('1001')
  })
})

// ── Config validators ──────────────────────────────────────────────────

describe('event-trigger config validators for the additional providers', () => {
  it('Notion accepts an optional databaseId filter', () => {
    expect(validateEventTriggerConfig('notion', {})).toEqual([])
    expect(validateEventTriggerConfig('notion', { databaseId: 'db-1' })).toEqual([])
    expect(validateEventTriggerConfig('notion', { databaseId: 123 }).length).toBeGreaterThan(0)
  })

  it('ClickUp requires a numeric listId', () => {
    expect(validateEventTriggerConfig('clickup', { listId: '123456' })).toEqual([])
    expect(validateEventTriggerConfig('clickup', { listId: 'abc' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('clickup', { listId: '' }).length).toBeGreaterThan(0)
  })

  it('Trello requires a listId', () => {
    expect(validateEventTriggerConfig('trello', { listId: 'list-1' })).toEqual([])
    expect(validateEventTriggerConfig('trello', { listId: '' }).length).toBeGreaterThan(0)
  })

  it('Mailchimp requires a listId', () => {
    expect(validateEventTriggerConfig('mailchimp', { listId: 'list-1' })).toEqual([])
    expect(validateEventTriggerConfig('mailchimp', { listId: '' }).length).toBeGreaterThan(0)
  })

  it('Klaviyo, ConvertKit, Intercom accept an empty config', () => {
    expect(validateEventTriggerConfig('klaviyo', {})).toEqual([])
    expect(validateEventTriggerConfig('convertkit', {})).toEqual([])
    expect(validateEventTriggerConfig('intercom', {})).toEqual([])
  })

  it('Box accepts an optional folderId (defaults to root)', () => {
    expect(validateEventTriggerConfig('box', {})).toEqual([])
    expect(validateEventTriggerConfig('box', { folderId: '0' })).toEqual([])
    expect(validateEventTriggerConfig('box', { folderId: '123' })).toEqual([])
    expect(validateEventTriggerConfig('box', { folderId: 123 }).length).toBeGreaterThan(0)
  })
})

// ── End-to-end provider poll (fake fetch — same path as production) ────

describe('event-trigger providers poll end-to-end with a fake fetch', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  function makeCtx(auth: Record<string, unknown>): ConnectorContext {
    return {
      auth: { type: 'api_key' as const, ...auth } as ConnectorContext['auth'],
      env: {},
    }
  }

  it('Notion: baseline returns zero; subsequent poll returns new pages', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://api.notion.com/v1/search')
      return new Response(JSON.stringify({
        results: [{
          object: 'page', id: 'page-uuid-3', url: 'https://notion.so/p3',
          created_time: '2023-01-01T00:00:03.000Z', last_edited_time: '2023-01-01T00:00:03.000Z',
          created_by: { id: 'u-3' }, parent: { type: 'database_id', database_id: 'db-1' },
          properties: { 'Name': { type: 'title', title: [{ plain_text: 'New page' }] } },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'notion-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.notion!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.notion!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.title).toBe('New page')
  })

  it('ClickUp: baseline returns zero; subsequent poll returns new tasks', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('api.clickup.com/v2/list/1234/task')
      return new Response(JSON.stringify({
        tasks: [{ id: '9999', name: 'New ClickUp task', status: { status: 'to do', color: '#888' }, assignees: [], due_date: null, url: 'https://app.clickup.com/t/9999', date_created: '1700000000000' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'clickup-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.clickup!.poll(ctx, { listId: '1234' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.clickup!.poll(ctx, { listId: '1234' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('New ClickUp task')
  })

  it('Trello: baseline returns zero; subsequent poll returns new cards', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('api.trello.com/1/lists/list-1/cards')
      return new Response(JSON.stringify([
        { id: 'xyz789abc012def345', name: 'New Trello card', shortUrl: 'https://trello.com/c/X', url: 'https://trello.com/c/X/1', idList: 'list-1', idBoard: 'board-1', due: null, closed: false, labels: [] },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'trello-key', accessToken: 'trello-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.trello!.poll(ctx, { listId: 'list-1' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.trello!.poll(ctx, { listId: 'list-1' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('New Trello card')
  })

  it('Mailchimp: baseline returns zero; subsequent poll returns new subscribers', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('.api.mailchimp.com/3.0/lists/list-1/members')
      return new Response(JSON.stringify({
        members: [{ id: 'mem-3', email_address: 'new@example.com', list_id: 'list-1', status: 'subscribed', timestamp_signup: '2023-01-01T00:00:03Z', timestamp_opt: '2023-01-01T00:00:03Z', last_changed: '2023-01-01T00:00:03Z', merge_fields: { FNAME: 'Sam' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'mailchimp-key-us21' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.mailchimp!.poll(ctx, { listId: 'list-1' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.mailchimp!.poll(ctx, { listId: 'list-1' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.emailAddress).toBe('new@example.com')
  })

  it('Mailchimp: rejects an API key with no data center suffix', async () => {
    const ctx = makeCtx({ apiKey: 'bad-key-no-suffix' })
    await expect(EVENT_TRIGGER_PROVIDERS.mailchimp!.poll(ctx, { listId: 'list-1' }, null))
      .rejects.toThrow(/data center/i)
  })

  it('Klaviyo: baseline returns zero; subsequent poll returns new profiles', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('a.klaviyo.com/api/profiles/')
      return new Response(JSON.stringify({
        data: [{ id: 'profile-3', type: 'profile', attributes: { email: 'new@example.com', first_name: 'Sam', last_name: 'Lee', created: '2023-01-01T00:00:03Z' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'klaviyo-private-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.klaviyo!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.klaviyo!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.email).toBe('new@example.com')
  })

  it('ConvertKit: baseline returns zero; subsequent poll returns new subscribers', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('api.kit.com/v4/subscribers')
      return new Response(JSON.stringify({
        subscribers: [{ id: 2003, email_address: 'new@example.com', first_name: 'Sam', state: 'active', created_at: '2023-01-01T00:00:03Z' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'ck-secret' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.convertkit!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.convertkit!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.emailAddress).toBe('new@example.com')
  })

  it('Intercom: baseline returns zero; subsequent poll returns new conversations', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.intercom.io/conversations')
      return new Response(JSON.stringify({
        conversations: [{ id: '201', state: 'open', created_at: 1700000030, updated_at: 1700000030, contacts: { id: 'c-3' }, source: { type: 'conversation', delivered_as: 'customer_initiated' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'intercom-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.intercom!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.intercom!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.contactId).toBe('c-3')
  })

  it('Box: baseline returns zero; subsequent poll returns new files', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('api.box.com/2.0/folders/0/items')
      return new Response(JSON.stringify({
        entries: [{ type: 'file', id: '1003', name: 'new.pdf', size: 12345, modified_at: '2023-01-01T00:00:03Z', etag: 'aaa' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'box-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.box!.poll(ctx, { folderId: '0' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.box!.poll(ctx, { folderId: '0' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('new.pdf')
  })
})
