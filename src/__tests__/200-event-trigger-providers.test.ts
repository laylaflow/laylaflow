// End-to-end tests for the new event-trigger providers (Telegram, Discord,
// Sentry, Monday, Mixpanel, Pipedrive, WooCommerce, Linear, Jira, Asana).
//
// Each test:
// 1. Confirms the provider is registered in EVENT_TRIGGER_PROVIDERS.
// 2. Runs the provider's parse function against a recorded fixture — no
//    network — and asserts the parsed events carry the right payload shape,
//    the right id, and a sensible cursor.
// 3. Confirms validateEventTriggerConfig accepts a sane config and rejects
//    a broken one.
// 4. For a subset, runs the provider end-to-end through a fake fetch and the
//    real poller's ConnectorContext — same path production uses.
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { isEventTriggerIntegration, INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseTelegramUpdatesResponse } from '@/services/event-triggers/providers/telegram'
import { parseDiscordMessagesResponse } from '@/services/event-triggers/providers/discord'
import { parseSentryIssuesResponse } from '@/services/event-triggers/providers/sentry'
import { parseMondayItemsResponse } from '@/services/event-triggers/providers/monday'
import { parseMixpanelEventsResponse } from '@/services/event-triggers/providers/mixpanel'
import { parsePipedriveDealsResponse } from '@/services/event-triggers/providers/pipedrive'
import { parseWooCommerceOrdersResponse } from '@/services/event-triggers/providers/woocommerce'
import { parseLinearIssuesResponse } from '@/services/event-triggers/providers/linear'
import { parseJiraIssuesResponse } from '@/services/event-triggers/providers/jira'
import { parseAsanaTasksResponse } from '@/services/event-triggers/providers/asana'
import type { ConnectorContext } from '@/services/connectors/types'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'

// ── Provider registration ──────────────────────────────────────────────

describe('event-trigger providers for the new connectors are registered', () => {
  const expected: Array<'telegram' | 'discord' | 'sentry' | 'monday' | 'mixpanel' | 'pipedrive' | 'woocommerce' | 'linear' | 'jira' | 'asana'> = [
    'telegram', 'discord', 'sentry', 'monday', 'mixpanel', 'pipedrive', 'woocommerce', 'linear', 'jira', 'asana',
  ]
  for (const key of expected) {
    it(`${key} is registered in EVENT_TRIGGER_PROVIDERS and isEventTriggerIntegration`, () => {
      expect(isEventTriggerIntegration(key)).toBe(true)
      expect(EVENT_TRIGGER_PROVIDERS[key]).toBeDefined()
    })
    it(`${key} emits its declared event`, () => {
      expect(INTEGRATION_EVENTS[key]).toBeDefined()
    })
  }
})

// ── Parsers against recorded fixtures (no network) ───────────────────

describe('event-trigger provider parsers against recorded fixtures', () => {
  it('Telegram: parses two new bot messages and produces the right cursor', () => {
    const body = [
      { update_id: 100, message: { message_id: 1, date: 1700000000, text: 'Hello', chat: { id: 'c1', type: 'private', title: '' }, from: { id: 'u1', username: 'alice', first_name: 'Alice' } } },
      { update_id: 101, message: { message_id: 2, date: 1700000010, text: 'Help', chat: { id: 'c1', type: 'private', title: '' }, from: { id: 'u2', username: 'bob', first_name: 'Bob' } } },
      { update_id: 102, message: { message_id: 3, date: 1700000020, text: 'Old', chat: { id: 'c1', type: 'private', title: '' }, from: { id: 'u1' } } }, // appears "old" if cursor advanced past it
    ]
    const { events } = parseTelegramUpdatesResponse(body, { offset: 100 })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('101')
    expect(events[0].payload.text).toBe('Help')
    expect(events[0].payload.fromUsername).toBe('bob')
    expect((events[0].cursor as { offset: number }).offset).toBe(102)
    expect(events[1].id).toBe('102')
    expect((events[1].cursor as { offset: number }).offset).toBe(103)
  })

  it('Telegram: chat filter is applied by the poller (parser returns all candidates)', () => {
    const body = [
      { update_id: 5, message: { message_id: 1, date: 1700000000, text: 'Hi', chat: { id: 'chatA', type: 'group' }, from: { id: 'u1' } } },
      { update_id: 6, message: { message_id: 2, date: 1700000010, text: 'Hi', chat: { id: 'chatB', type: 'group' }, from: { id: 'u2' } } },
    ]
    const { events } = parseTelegramUpdatesResponse(body, { offset: 4 })
    expect(events.length).toBe(2)
    expect(events[0].payload.chatId).toBe('chatA')
    expect(events[1].payload.chatId).toBe('chatB')
  })

  it('Discord: parses two new channel messages and produces the right cursor', () => {
    const body = [
      { id: '1000000000000000001', timestamp: '2023-01-01T00:00:01.000Z', content: 'First', author: { id: 'u1', username: 'alice', bot: false }, channel_id: 'c1', attachments: [] },
      { id: '1000000000000000002', timestamp: '2023-01-01T00:00:02.000Z', content: 'Second', author: { id: 'u2', username: 'bob', bot: true }, channel_id: 'c1', attachments: [{ id: 'a1' }] },
    ]
    const { events } = parseDiscordMessagesResponse(body, { lastId: '1000000000000000000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1000000000000000001')
    expect(events[0].payload.content).toBe('First')
    expect(events[0].payload.authorUsername).toBe('alice')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('1000000000000000001')
    expect(events[1].payload.authorIsBot).toBe(true)
    expect(events[1].payload.attachmentCount).toBe(1)
  })

  it('Discord: skips messages already seen (cursor at the newest)', () => {
    const body = [
      { id: '1000000000000000001', timestamp: '2023-01-01T00:00:01.000Z', content: 'Old', author: { id: 'u1', username: 'alice' }, channel_id: 'c1', attachments: [] },
    ]
    const { events } = parseDiscordMessagesResponse(body, { lastId: '1000000000000000001' })
    expect(events.length).toBe(0)
  })

  it('Sentry: parses two new unresolved issues and produces the right cursor', () => {
    const body = [
      { id: 'issue-1', shortId: 'PROJ-AAA', title: 'TypeError', permalink: 'https://sentry.io/.../1', level: 'error', status: 'unresolved', firstSeen: '2023-01-01T00:00:01Z', lastSeen: '2023-01-01T00:05:00Z', count: '5', project: { slug: 'api' } },
      { id: 'issue-2', shortId: 'PROJ-BBB', title: 'NullPointer', permalink: 'https://sentry.io/.../2', level: 'fatal', status: 'unresolved', firstSeen: '2023-01-01T00:00:02Z', lastSeen: '2023-01-01T00:06:00Z', count: '3', project: { slug: 'api' } },
    ]
    const { events } = parseSentryIssuesResponse(body, { lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('issue-1')
    expect(events[0].payload.title).toBe('TypeError')
    expect(events[0].payload.projectSlug).toBe('api')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('issue-1')
    expect(events[1].payload.level).toBe('fatal')
  })

  it('Monday.com: parses two new items on a board', () => {
    const body = {
      data: {
        boards: [
          {
            items: [
              { id: '101', name: 'Task A', board_id: '1', group: { id: 'topics', title: 'Topics' }, created_at: '2023-01-01T00:00:01Z' },
              { id: '102', name: 'Task B', board_id: '1', group: { id: 'done', title: 'Done' }, created_at: '2023-01-01T00:00:02Z' },
            ],
          },
        ],
      },
    }
    const { events } = parseMondayItemsResponse(body, { lastId: '100' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('101')
    expect(events[0].payload.name).toBe('Task A')
    expect(events[0].payload.groupTitle).toBe('Topics')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('101')
  })

  it('Mixpanel: parses events of mixed names', () => {
    const body = {
      data: {
        'signup_completed': [
          { event: { distinct_id: 'u1', time: 1700000000, properties: { plan: 'pro', source: 'email' } } },
        ],
        'purchase': [
          { event: { distinct_id: 'u2', time: 1700000010, properties: { amount: 49.99, currency: 'USD' } } },
        ],
      },
    }
    // Cursor is in milliseconds (Mixpanel stores time in seconds; we convert).
    const { events } = parseMixpanelEventsResponse(body, { lastTime: 1699999999 * 1000 })
    expect(events.length).toBe(2)
    expect(events[0].payload.eventName).toBe('signup_completed')
    expect(events[0].payload.distinctId).toBe('u1')
    expect((events[0].payload.properties as Record<string, unknown>).plan).toBe('pro')
    expect((events[0].cursor as { lastTime: number }).lastTime).toBe(1700000000 * 1000)
    expect(events[1].payload.eventName).toBe('purchase')
  })

  it('Mixpanel: redacts keys that smell like secrets', () => {
    const body = {
      data: {
        'event': [
          { event: { distinct_id: 'u1', time: 1700000000, properties: { api_key: 'sk-xxx', amount: 10, password: 'pw', token: 'tk-xxx' } } },
        ],
      },
    }
    const { events } = parseMixpanelEventsResponse(body, { lastTime: 1699999999 * 1000 })
    expect(events.length).toBe(1)
    const props = events[0].payload.properties as Record<string, unknown>
    expect(props.api_key).toBeUndefined()
    expect(props.password).toBeUndefined()
    expect(props.token).toBeUndefined()
    expect(props.amount).toBe(10)
  })

  it('Pipedrive: parses two new deals', () => {
    const body = { data: [
      { id: 100, title: 'Deal A', value: 1000, currency: 'USD', status: 'open', person_id: 1, org_id: 2, stage_id: 3, add_time: '2023-01-01T00:00:01Z' },
      { id: 101, title: 'Deal B', value: 500, currency: 'USD', status: 'won', person_id: 4, org_id: 5, stage_id: 6, add_time: '2023-01-01T00:00:02Z' },
    ] }
    const { events } = parsePipedriveDealsResponse(body, { lastId: '99' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('100')
    expect(events[0].payload.title).toBe('Deal A')
    expect(events[0].payload.value).toBe(1000)
    expect((events[0].cursor as { lastId: string }).lastId).toBe('100')
  })

  it('WooCommerce: parses two new orders with billing info', () => {
    const body = [
      { id: 1001, status: 'processing', total: '49.99', currency: 'USD', customer_id: 5, billing: { email: 'cust@example.com', first_name: 'Sam', last_name: 'Lee' }, payment_method: 'stripe', payment_method_title: 'Credit Card', date_created: '2023-01-01T00:00:01Z' },
      { id: 1002, status: 'on-hold', total: '99.00', currency: 'USD', customer_id: 6, billing: { email: 'jordan@example.com', first_name: 'Jordan', last_name: 'Patel' }, payment_method: 'bacs', payment_method_title: 'Bank Transfer', date_created: '2023-01-01T00:00:02Z' },
    ]
    const { events } = parseWooCommerceOrdersResponse(body, { lastId: '1000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('1001')
    expect(events[0].payload.total).toBe('49.99')
    expect(events[0].payload.customerEmail).toBe('cust@example.com')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('1001')
  })

  it('Linear: parses two new issues with team and assignee info', () => {
    const body = {
      data: {
        issues: {
          nodes: [
            { id: 'issue-uuid-1', identifier: 'ENG-101', title: 'Bug A', createdAt: '2023-01-01T00:00:01.000Z', url: 'https://linear.app/.../1', priority: 2, team: { id: 'team-1', key: 'ENG' }, assignee: { id: 'user-1', name: 'Alice' }, state: { name: 'Backlog' } },
            { id: 'issue-uuid-2', identifier: 'ENG-102', title: 'Bug B', createdAt: '2023-01-01T00:00:02.000Z', url: 'https://linear.app/.../2', priority: 3, team: { id: 'team-1', key: 'ENG' }, assignee: { id: 'user-2', name: 'Bob' }, state: { name: 'In Progress' } },
          ],
        },
      },
    }
    const { events } = parseLinearIssuesResponse(body, { lastCreatedAt: Date.parse('2023-01-01T00:00:00.000Z'), lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('issue-uuid-1')
    expect(events[0].payload.identifier).toBe('ENG-101')
    expect(events[0].payload.teamKey).toBe('ENG')
    expect((events[0].cursor as { lastCreatedAt: number; lastId: string }).lastId).toBe('issue-uuid-1')
  })

  it('Jira: parses two new issues with project and assignee info', () => {
    const body = {
      issues: [
        { id: '10001', key: 'ENG-101', fields: { summary: 'Bug A', project: { key: 'ENG', name: 'Engineering' }, status: { name: 'To Do' }, assignee: { accountId: 'user-1', displayName: 'Alice' }, reporter: { accountId: 'user-2', displayName: 'Bob' }, created: '2023-01-01T00:00:01.000Z' } },
        { id: '10002', key: 'ENG-102', fields: { summary: 'Bug B', project: { key: 'ENG', name: 'Engineering' }, status: { name: 'In Progress' }, assignee: { accountId: 'user-3', displayName: 'Carol' }, reporter: { accountId: 'user-2', displayName: 'Bob' }, created: '2023-01-01T00:00:02.000Z' } },
      ],
    }
    const { events } = parseJiraIssuesResponse(body, { lastId: '10000' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('10001')
    expect(events[0].payload.key).toBe('ENG-101')
    expect(events[0].payload.projectKey).toBe('ENG')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('10001')
  })

  it('Asana: parses two new tasks on a project', () => {
    const body = {
      data: [
        { gid: '111111111111111', name: 'Task A', completed: false, assignee: 'user-1', due_on: '2023-01-15', modified_at: '2023-01-01T00:00:01.000Z', created_at: '2023-01-01T00:00:01.000Z', projects: [{ gid: 'project-1' }] },
        { gid: '111111111111112', name: 'Task B', completed: true, assignee: 'user-2', due_on: '2023-01-20', modified_at: '2023-01-01T00:00:02.000Z', created_at: '2023-01-01T00:00:02.000Z', projects: [{ gid: 'project-1' }] },
      ],
    }
    const { events } = parseAsanaTasksResponse(body, { lastId: '111111111111110' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('111111111111111')
    expect(events[0].payload.name).toBe('Task A')
    expect(events[0].payload.projectGid).toBe('project-1')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('111111111111111')
  })
})

// ── Config validators ──────────────────────────────────────────────────

describe('event-trigger config validators for the new providers', () => {
  it('Discord requires a snowflake channelId', () => {
    expect(validateEventTriggerConfig('discord', { channelId: '123456789012345678' })).toEqual([])
    expect(validateEventTriggerConfig('discord', { channelId: '' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('discord', { channelId: 'not-a-snowflake' }).length).toBeGreaterThan(0)
  })

  it('Sentry requires an organizationSlug', () => {
    expect(validateEventTriggerConfig('sentry', { organizationSlug: 'my-org' })).toEqual([])
    expect(validateEventTriggerConfig('sentry', { organizationSlug: '' }).length).toBeGreaterThan(0)
  })

  it('Monday.com requires a numeric boardId', () => {
    expect(validateEventTriggerConfig('monday', { boardId: '123456' })).toEqual([])
    expect(validateEventTriggerConfig('monday', { boardId: '123' })).toEqual([])
    expect(validateEventTriggerConfig('monday', { boardId: 'abc' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('monday', { boardId: '' }).length).toBeGreaterThan(0)
  })

  it('Telegram accepts an optional chatIds filter (empty = all chats)', () => {
    expect(validateEventTriggerConfig('telegram', {})).toEqual([])
    expect(validateEventTriggerConfig('telegram', { chatIds: 'c1,c2' })).toEqual([])
    expect(validateEventTriggerConfig('telegram', { chatIds: 123 }).length).toBeGreaterThan(0)
  })

  it('Jira requires a cloudId', () => {
    expect(validateEventTriggerConfig('jira', { cloudId: 'abc-cloud-id' })).toEqual([])
    expect(validateEventTriggerConfig('jira', { cloudId: '' }).length).toBeGreaterThan(0)
  })

  it('Asana requires a numeric projectGid', () => {
    expect(validateEventTriggerConfig('asana', { projectGid: '111111111111111' })).toEqual([])
    expect(validateEventTriggerConfig('asana', { projectGid: 'short' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('asana', { projectGid: '' }).length).toBeGreaterThan(0)
  })

  it('Pipedrive, WooCommerce, Linear accept an empty config', () => {
    expect(validateEventTriggerConfig('pipedrive', {})).toEqual([])
    expect(validateEventTriggerConfig('woocommerce', {})).toEqual([])
    expect(validateEventTriggerConfig('linear', {})).toEqual([])
  })

  it('Mixpanel accepts optional events and distinctId filters', () => {
    expect(validateEventTriggerConfig('mixpanel', {})).toEqual([])
    expect(validateEventTriggerConfig('mixpanel', { events: 'signup,purchase' })).toEqual([])
    expect(validateEventTriggerConfig('mixpanel', { events: 123 }).length).toBeGreaterThan(0)
  })
})

// ── End-to-end provider poll (fake fetch — same path as production) ────

describe('event-trigger providers poll end-to-end with a fake fetch', () => {
  const originalFetch = globalThis.fetch
  // WooCommerce polls a customer-chosen host through the DNS-pinned transport; point it at the
  // fake fetch so the test never touches DNS.
  beforeEach(() => { setPublicHostFetchForTest((url, init) => globalThis.fetch(url, init)) })
  afterEach(() => { globalThis.fetch = originalFetch; setPublicHostFetchForTest(null) })

  function makeCtx(auth: Record<string, unknown>): ConnectorContext {
    return {
      auth: { type: 'api_key' as const, ...auth } as ConnectorContext['auth'],
      env: {},
    }
  }

  it('Telegram: baseline poll returns zero events and advances offset past pending updates', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/getUpdates')) {
        return new Response(JSON.stringify({ ok: true, result: [{ update_id: 500, message: { text: 'old', date: 1700000000, chat: { id: 'c1' }, from: { id: 'u' } } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 404 })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: '123:ABC' })
    const result = await EVENT_TRIGGER_PROVIDERS.telegram!.poll(ctx, {}, null)
    expect(result.events).toEqual([])
    expect((result.nextCursor as { offset: number }).offset).toBe(501) // last_update_id + 1
  })

  it('Telegram: subsequent poll returns the new messages and advances the offset', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/getUpdates')) {
        return new Response(JSON.stringify({ ok: true, result: [
          { update_id: 601, message: { message_id: 1, date: 1700000010, text: 'New1', chat: { id: 'c1', type: 'private' }, from: { id: 'u1', username: 'alice' } } },
          { update_id: 602, message: { message_id: 2, date: 1700000020, text: 'New2', chat: { id: 'c2', type: 'group' }, from: { id: 'u2', username: 'bob' } } },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 404 })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: '123:ABC' })
    const result = await EVENT_TRIGGER_PROVIDERS.telegram!.poll(ctx, { chatIds: 'c1' }, { offset: 600 })
    // chatIds filter applies in the poller, only c1's message survives.
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.text).toBe('New1')
    expect((result.nextCursor as { offset: number }).offset).toBe(602)
  })

  it('Discord: baseline returns zero events; subsequent poll returns new messages', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      // The baseline does NOT make a network call. So callCount === 1 is the subsequent poll.
      expect(url).toContain('/channels/123456789012345678/messages')
      return new Response(JSON.stringify([
        { id: '1000000000000000005', timestamp: '2023-01-01T00:00:05.000Z', content: 'New', author: { id: 'u1', username: 'alice', bot: false }, channel_id: '123456789012345678', attachments: [] },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'discord-bot-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.discord!.poll(ctx, { channelId: '123456789012345678' }, null)
    expect(baseline.events).toEqual([])
    const baselineCursor = baseline.nextCursor as { lastId: string }
    expect(baselineCursor.lastId).toBe('0')
    const result = await EVENT_TRIGGER_PROVIDERS.discord!.poll(ctx, { channelId: '123456789012345678' }, baselineCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.content).toBe('New')
  })

  it('Sentry: baseline returns zero events; subsequent poll returns new unresolved issues', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('sentry.io/api/0/organizations/my-org/issues/')
      return new Response(JSON.stringify([
        { id: 'issue-3', shortId: 'P-A', title: 'New bug', permalink: 'https://sentry.io/.../3', level: 'error', status: 'unresolved', firstSeen: '2023-01-01T00:00:03Z', lastSeen: '2023-01-01T00:05:00Z', count: '2', project: { slug: 'api' } },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'sentry-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.sentry!.poll(ctx, { organizationSlug: 'my-org' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.sentry!.poll(ctx, { organizationSlug: 'my-org' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.title).toBe('New bug')
  })

  it('Pipedrive: baseline returns zero; subsequent poll returns new deals', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toContain('api.pipedrive.com/v1/deals')
      return new Response(JSON.stringify({ data: [
        { id: 200, title: 'New deal', value: 1500, currency: 'USD', status: 'open', person_id: 1, org_id: 2, stage_id: 3, add_time: '2023-01-01T00:00:01Z' },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'pd-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.pipedrive!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.pipedrive!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.title).toBe('New deal')
  })

  it('WooCommerce: baseline returns zero; subsequent poll returns new orders', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toContain('shop.example.com/wp-json/wc/v3/orders')
      return new Response(JSON.stringify([
        { id: 2001, status: 'processing', total: '15.00', currency: 'USD', customer_id: 7, billing: { email: 'cust@example.com', first_name: 'Sam', last_name: 'L' }, payment_method: 'stripe', payment_method_title: 'Card', date_created: '2023-01-01T00:00:01Z' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'ck_xxx', password: 'cs_xxx', shop: 'https://shop.example.com' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.woocommerce!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.woocommerce!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.total).toBe('15.00')
  })

  it('Asana: baseline returns zero; subsequent poll returns new tasks', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toContain('app.asana.com/api/1.0/projects/111111111111111/tasks')
      return new Response(JSON.stringify({ data: [
        { gid: '111111111111120', name: 'New task', completed: false, assignee: 'u1', due_on: '2023-01-15', modified_at: '2023-01-01T00:00:01.000Z', created_at: '2023-01-01T00:00:01.000Z', projects: [{ gid: '111111111111111' }] },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'asana-pat' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.asana!.poll(ctx, { projectGid: '111111111111111' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.asana!.poll(ctx, { projectGid: '111111111111111' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('New task')
  })

  it('Monday.com: baseline returns zero; subsequent poll returns new items', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toBe('https://api.monday.com/v2')
      return new Response(JSON.stringify({ data: { boards: [{ items: [
        { id: '200', name: 'New item', board_id: '99', group: { id: 'topics', title: 'Topics' }, created_at: '2023-01-01T00:00:01Z' },
      ] }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'monday-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.monday!.poll(ctx, { boardId: '99' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.monday!.poll(ctx, { boardId: '99' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('New item')
  })

  it('Linear: baseline returns zero; subsequent poll returns new issues', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      expect(String(input)).toBe('https://api.linear.app/graphql')
      return new Response(JSON.stringify({ data: { issues: { nodes: [
        { id: 'issue-uuid-3', identifier: 'ENG-103', title: 'New bug', createdAt: '2023-01-01T00:00:03.000Z', url: 'https://linear.app/.../3', priority: 1, team: { id: 'team-1', key: 'ENG' }, assignee: { id: 'user-1', name: 'Alice' }, state: { name: 'Backlog' } },
      ] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'lin_api_key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.linear!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.linear!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.identifier).toBe('ENG-103')
  })

  it('Jira: baseline returns zero; subsequent poll returns new issues', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toContain('api.atlassian.com/ex/jira/cloud-abc/rest/api/3/search')
      return new Response(JSON.stringify({ issues: [
        { id: '10010', key: 'ENG-105', fields: { summary: 'New Jira bug', project: { key: 'ENG', name: 'Engineering' }, status: { name: 'To Do' }, assignee: { accountId: 'user-1', displayName: 'Alice' }, reporter: { accountId: 'user-2', displayName: 'Bob' }, created: '2023-01-01T00:00:03.000Z' } },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'jira-token', username: 'bot@example.com' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.jira!.poll(ctx, { cloudId: 'cloud-abc' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.jira!.poll(ctx, { cloudId: 'cloud-abc' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.key).toBe('ENG-105')
  })

  it('Mixpanel: baseline returns zero; subsequent poll returns new events', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      expect(url).toContain('mixpanel.com/api/2.0/events/')
      return new Response(JSON.stringify({ data: {
        'signup_completed': [
          { event: { distinct_id: 'u1', time: Math.floor(Date.now() / 1000), properties: { plan: 'pro' } } },
        ],
      } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'svc-id', password: 'svc-secret' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.mixpanel!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.mixpanel!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.eventName).toBe('signup_completed')
  })

  it('Telegram: 401 from Telegram disables the trigger (throws auth error)', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: false, description: 'Unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'bad-token' })
    await expect(EVENT_TRIGGER_PROVIDERS.telegram!.poll(ctx, {}, { offset: 0 })).rejects.toThrow()
  })
})
