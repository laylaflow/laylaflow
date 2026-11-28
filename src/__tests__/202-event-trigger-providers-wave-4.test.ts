// End-to-end tests for the additional event-trigger providers added in the
// fourth wave (Todoist, Basecamp, Greenhouse, Lever, BambooHR, Calendly).
import { describe, expect, it, afterEach } from 'bun:test'
import { EVENT_TRIGGER_PROVIDERS, validateEventTriggerConfig } from '@/services/event-triggers'
import { INTEGRATION_EVENTS } from '@/services/event-triggers/types'
import { parseTodoistTasksResponse } from '@/services/event-triggers/providers/todoist'
import { parseBasecampTodosResponse } from '@/services/event-triggers/providers/basecamp'
import { parseGreenhouseCandidatesResponse } from '@/services/event-triggers/providers/greenhouse'
import { parseLeverCandidatesResponse } from '@/services/event-triggers/providers/lever'
import { parseBambooHREmployeesResponse } from '@/services/event-triggers/providers/bamboohr'
import { parseCalendlyInviteesResponse } from '@/services/event-triggers/providers/calendly'
import type { ConnectorContext } from '@/services/connectors/types'

// ── Provider registration ──────────────────────────────────────────────

describe('event-trigger providers for wave 4 are registered', () => {
  const expected = ['todoist', 'basecamp', 'greenhouse', 'lever', 'bamboohr', 'calendly'] as const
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
  it('Todoist: parses two new tasks', () => {
    const body = [
      { id: '9999999999', content: 'New task A', project_id: 'p1', section_id: null, parent_id: null, priority: 1, url: 'https://todoist.com/showTask?id=9999999999', created: '2023-01-01T00:00:01Z' },
      { id: '10000000000', content: 'New task B', project_id: 'p1', section_id: 's1', parent_id: null, priority: 3, url: 'https://todoist.com/showTask?id=10000000000', created: '2023-01-01T00:00:02Z' },
    ]
    const { events } = parseTodoistTasksResponse(body, { lastId: '9999999998' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('9999999999')
    expect(events[0].payload.content).toBe('New task A')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('9999999999')
  })

  it('Basecamp: parses two new to-dos', () => {
    const body = [
      { id: 201, content: 'Todo A', due_on: '2023-01-15', completed: false, created_at: '2023-01-01T00:00:01Z', bucket: { id: 99 }, parent: { id: 88 }, assignees: [{ id: 1, name: 'Alice' }] },
      { id: 202, content: 'Todo B', due_on: null, completed: false, created_at: '2023-01-01T00:00:02Z', bucket: { id: 99 }, parent: { id: 88 }, assignees: [] },
    ]
    const { events } = parseBasecampTodosResponse(body, { lastId: '200' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('201')
    expect(events[0].payload.content).toBe('Todo A')
    expect(events[0].payload.bucketId).toBe('99')
    expect(events[0].payload.todolistId).toBe('88')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('201')
  })

  it('Greenhouse: parses two new candidates', () => {
    const body = [
      { id: 501, first_name: 'Sam', last_name: 'Tanaka', email_addresses: [{ value: 'sam@example.com', type: 'personal' }], phone_numbers: [], applications: [{ id: 1, job_id: 2, stage: { name: 'Applied' } }], created_at: '2023-01-01T00:00:01Z' },
      { id: 502, first_name: 'Pat', last_name: 'Patel', email_addresses: [], phone_numbers: [{ value: '+15551234567', type: 'mobile' }], applications: [], created_at: '2023-01-01T00:00:02Z' },
    ]
    const { events } = parseGreenhouseCandidatesResponse(body, { lastId: '500' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('501')
    expect(events[0].payload.firstName).toBe('Sam')
    expect((events[0].payload.emails as Array<{ value: string }>)[0].value).toBe('sam@example.com')
    expect((events[0].payload.applications as Array<{ stageName: string }>)[0].stageName).toBe('Applied')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('501')
  })

  it('Lever: parses two new candidates', () => {
    const body = {
      data: [
        { id: 'cand-uuid-1', name: 'Sam Tanaka', emails: [{ value: 'sam@example.com', type: 'personal' }], phones: [], tags: ['referral', 'frontend'], createdAt: 1700000000000 },
        { id: 'cand-uuid-2', name: 'Pat Patel', emails: [], phones: [{ value: '+15551234567', type: 'mobile' }], tags: [], createdAt: 1700000010000 },
      ],
    }
    const { events } = parseLeverCandidatesResponse(body, { lastCreatedAt: 1699999999999, lastId: '' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('cand-uuid-1')
    expect(events[0].payload.name).toBe('Sam Tanaka')
    expect((events[0].cursor as { lastCreatedAt: number; lastId: string }).lastId).toBe('cand-uuid-1')
  })

  it('BambooHR: parses two new employees', () => {
    // BambooHR has two response shapes — test the modern one where employees carry fields directly.
    const body = {
      employees: [
        { id: '301', displayName: 'Sam Tanaka', jobTitle: 'Engineer', department: 'Eng', location: 'NYC', workEmail: 'sam@example.com', workPhone: '+15551234567' },
        { id: '302', displayName: 'Pat Patel', jobTitle: 'PM', department: 'Product', location: 'Remote', workEmail: 'pat@example.com', workPhone: '' },
      ],
    }
    const { events } = parseBambooHREmployeesResponse(body, { lastId: '300' })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('301')
    expect(events[0].payload.displayName).toBe('Sam Tanaka')
    expect(events[0].payload.workEmail).toBe('sam@example.com')
    expect((events[0].cursor as { lastId: string }).lastId).toBe('301')
  })

  it('BambooHR: parses the legacy shape with nested `fields`', () => {
    const body = {
      employees: [
        { id: '401', fields: { displayName: 'Jordan Lee', jobTitle: 'Designer', workEmail: 'jordan@example.com' } },
      ],
    }
    const { events } = parseBambooHREmployeesResponse(body, { lastId: '400' })
    expect(events.length).toBe(1)
    expect(events[0].payload.displayName).toBe('Jordan Lee')
    expect(events[0].payload.workEmail).toBe('jordan@example.com')
  })

  it('Calendly: parses two new invitees', () => {
    const body = {
      data: [
        { uri: 'https://api.calendly.com/scheduled_events/abc/invitees/inv-1', name: 'Sam Lee', email: 'sam@example.com', status: 'active', created_at: '2023-01-01T00:00:01Z', event: 'https://api.calendly.com/scheduled_events/abc', event_type: 'https://api.calendly.com/event_types/xyz' },
        { uri: 'https://api.calendly.com/scheduled_events/abc/invitees/inv-2', name: 'Pat Patel', email: 'pat@example.com', status: 'active', created_at: '2023-01-01T00:00:02Z', event: 'https://api.calendly.com/scheduled_events/abc', event_type: 'https://api.calendly.com/event_types/xyz' },
      ],
    }
    const { events } = parseCalendlyInviteesResponse(body, { lastCreatedAtMs: 0 })
    expect(events.length).toBe(2)
    expect(events[0].id).toBe('inv-1')
    expect(events[0].payload.email).toBe('sam@example.com')
    expect((events[0].cursor as { lastCreatedAtMs: number }).lastCreatedAtMs).toBe(Date.parse('2023-01-01T00:00:01Z'))
  })
})

// ── Config validators ──────────────────────────────────────────────────

describe('event-trigger config validators for wave 4', () => {
  it('Todoist accepts an optional projectId filter', () => {
    expect(validateEventTriggerConfig('todoist', {})).toEqual([])
    expect(validateEventTriggerConfig('todoist', { projectId: '123' })).toEqual([])
    expect(validateEventTriggerConfig('todoist', { projectId: 123 }).length).toBeGreaterThan(0)
  })

  it('Basecamp requires accountId, projectId, and todolistId', () => {
    expect(validateEventTriggerConfig('basecamp', { accountId: '99', projectId: '88', todolistId: '77' })).toEqual([])
    expect(validateEventTriggerConfig('basecamp', { projectId: '88', todolistId: '77' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('basecamp', { accountId: '99', todolistId: '77' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('basecamp', { accountId: '99', projectId: '88' }).length).toBeGreaterThan(0)
  })

  it('Greenhouse, Lever, BambooHR, Calendly accept an empty config', () => {
    expect(validateEventTriggerConfig('greenhouse', {})).toEqual([])
    expect(validateEventTriggerConfig('lever', {})).toEqual([])
    expect(validateEventTriggerConfig('bamboohr', {})).toEqual([])
    expect(validateEventTriggerConfig('calendly', {})).toEqual([])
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

  it('Todoist: baseline returns zero; subsequent poll returns new tasks', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.todoist.com/rest/v2/tasks')
      return new Response(JSON.stringify([
        { id: '9999999999', content: 'New task', project_id: 'p1', section_id: null, parent_id: null, priority: 1, url: 'https://todoist.com/showTask?id=9999999999', created: '2023-01-01T00:00:01Z' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'todoist-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.todoist!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.todoist!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.content).toBe('New task')
  })

  it('Basecamp: baseline returns zero; subsequent poll returns new to-dos', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('3.basecampapi.com/123/buckets/456/todolists/789/todos.json')
      return new Response(JSON.stringify([
        { id: 201, content: 'New Basecamp to-do', due_on: '2023-01-15', completed: false, created_at: '2023-01-01T00:00:01Z', bucket: { id: 456 }, parent: { id: 789 }, assignees: [] },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'basecamp-token', accountId: '123' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.basecamp!.poll(ctx, { accountId: '123', projectId: '456', todolistId: '789' }, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.basecamp!.poll(ctx, { accountId: '123', projectId: '456', todolistId: '789' }, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.content).toBe('New Basecamp to-do')
  })

  it('Greenhouse: baseline returns zero; subsequent poll returns new candidates', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('harvest.greenhouse.io/v1/candidates')
      return new Response(JSON.stringify([
        { id: 501, first_name: 'Sam', last_name: 'Tanaka', email_addresses: [{ value: 'sam@example.com', type: 'personal' }], phone_numbers: [], applications: [], created_at: '2023-01-01T00:00:01Z' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'gh-key' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.greenhouse!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.greenhouse!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.firstName).toBe('Sam')
  })

  it('Lever: baseline returns zero; subsequent poll returns new candidates', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://api.lever.co/v1/candidates?limit=50')
      return new Response(JSON.stringify({ data: [
        { id: 'cand-uuid-3', name: 'Sam Tanaka', emails: [{ value: 'sam@example.com', type: 'personal' }], phones: [], tags: ['referral'], createdAt: 1700000030000 },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'lever-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.lever!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.lever!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.name).toBe('Sam Tanaka')
  })

  it('BambooHR: baseline returns zero; subsequent poll returns new employees', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      expect(String(input)).toContain('api.bamboohr.com/api/gateway.php/acme/v1/employees/directory')
      return new Response(JSON.stringify({ employees: [
        { id: '301', displayName: 'Sam Tanaka', jobTitle: 'Engineer', department: 'Eng', workEmail: 'sam@example.com' },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ apiKey: 'bhr-key', site: 'acme' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.bamboohr!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.bamboohr!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.displayName).toBe('Sam Tanaka')
  })

  it('BambooHR: rejects missing subdomain with a permanent error', async () => {
    const ctx = makeCtx({ apiKey: 'bhr-key' })
    await expect(EVENT_TRIGGER_PROVIDERS.bamboohr!.poll(ctx, {}, null))
      .rejects.toThrow(/subdomain/i)
  })

  it('Calendly: baseline returns zero; subsequent poll returns new invitees', async () => {
    let callCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callCount++
      const url = String(input)
      if (callCount === 1) {
        // /users/me
        expect(url).toBe('https://api.calendly.com/users/me')
        return new Response(JSON.stringify({ resource: { uri: 'https://api.calendly.com/users/abc-123', name: 'Test User' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (callCount === 2) {
        // /scheduled_events
        expect(url).toContain('api.calendly.com/scheduled_events?user=')
        return new Response(JSON.stringify({ data: [{ uri: 'https://api.calendly.com/scheduled_events/evt-1', name: 'Test event' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      // /scheduled_events/.../invitees
      expect(url).toContain('api.calendly.com/scheduled_events/evt-1/invitees')
      return new Response(JSON.stringify({ data: [
        { uri: 'https://api.calendly.com/scheduled_events/evt-1/invitees/inv-3', name: 'Sam Lee', email: 'sam@example.com', status: 'active', created_at: '2023-01-01T00:00:03Z', event: 'https://api.calendly.com/scheduled_events/evt-1' },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const ctx = makeCtx({ accessToken: 'calendly-token' })
    const baseline = await EVENT_TRIGGER_PROVIDERS.calendly!.poll(ctx, {}, null)
    expect(baseline.events).toEqual([])
    const result = await EVENT_TRIGGER_PROVIDERS.calendly!.poll(ctx, {}, baseline.nextCursor)
    expect(result.events.length).toBe(1)
    expect(result.events[0].payload.email).toBe('sam@example.com')
  })
})
