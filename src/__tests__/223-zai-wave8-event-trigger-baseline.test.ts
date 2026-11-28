import { afterEach, describe, expect, it } from 'bun:test'
import type { ConnectorContext } from '@/services/connectors/types'
import type { EventTriggerProvider } from '@/services/event-triggers/types'
import { attentiveEventTriggerProvider } from '@/services/event-triggers/providers/attentive'
import { frontEventTriggerProvider } from '@/services/event-triggers/providers/front'
import { podiumEventTriggerProvider } from '@/services/event-triggers/providers/podium'
import { notionDatabasesEventTriggerProvider } from '@/services/event-triggers/providers/notion-databases'
import { hubspotDealsEventTriggerProvider } from '@/services/event-triggers/providers/hubspot-deals'
import { posthogEventTriggerProvider } from '@/services/event-triggers/providers/posthog'
import { splitEventTriggerProvider } from '@/services/event-triggers/providers/split'
import { linearProjectsEventTriggerProvider } from '@/services/event-triggers/providers/linear-projects'
import { mondayUpdatesEventTriggerProvider } from '@/services/event-triggers/providers/monday-updates'
import { freshdeskTicketsEventTriggerProvider } from '@/services/event-triggers/providers/freshdesk-tickets'
import { getBaselineCursorId } from '@/services/event-triggers/providers/shared'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const ctx = {
  auth: { type: 'api_key', apiKey: 'test-api-key', accessToken: 'test-access-token', site: 'acme' },
  env: {},
} as unknown as ConnectorContext

const json = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

async function expectBaselineThenOnlyNew(
  provider: EventTriggerProvider,
  config: Record<string, unknown>,
  baselineBody: unknown,
  nextBody: unknown,
  expectedBaselineId: string,
  expectedNewId: string,
) {
  let calls = 0
  globalThis.fetch = (async () => {
    calls++
    return json(calls === 1 ? baselineBody : nextBody)
  }) as unknown as typeof fetch

  const baseline = await provider.poll(ctx, config, null)
  expect(calls).toBe(1)
  expect(baseline.events).toEqual([])
  expect(baseline.nextCursor).toEqual({ lastId: expectedBaselineId })

  const next = await provider.poll(ctx, config, baseline.nextCursor)
  expect(calls).toBe(2)
  expect(next.events.map(event => event.id)).toEqual([expectedNewId])
}

describe('Z.ai Wave 8 event-trigger baseline watermark regressions', () => {
  it('preserves large numeric provider IDs without JavaScript number precision loss', () => {
    expect(getBaselineCursorId([{ id: '9007199254740993' }, { id: '9007199254740992' }], [], 'id', true)).toBe('9007199254740993')
  })

  it('Attentive snapshots existing subscribers instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(attentiveEventTriggerProvider, {},
      { subscribers: [{ id: 'sub-2' }, { id: 'sub-1' }] },
      { subscribers: [{ id: 'sub-3' }, { id: 'sub-2' }, { id: 'sub-1' }] },
      'sub-2', 'sub-3')
  })

  it('Front snapshots existing conversations instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(frontEventTriggerProvider, {},
      { _results: [{ id: 'cnv-2' }, { id: 'cnv-1' }] },
      { _results: [{ id: 'cnv-3' }, { id: 'cnv-2' }, { id: 'cnv-1' }] },
      'cnv-2', 'cnv-3')
  })

  it('Podium snapshots existing messages instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(podiumEventTriggerProvider, {},
      { data: [{ id: 'msg-2' }, { id: 'msg-1' }] },
      { data: [{ id: 'msg-3' }, { id: 'msg-2' }, { id: 'msg-1' }] },
      'msg-2', 'msg-3')
  })

  it('Notion snapshots existing database pages instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(notionDatabasesEventTriggerProvider, { databaseId: 'database-1' },
      { results: [{ object: 'page', id: 'page-2' }, { object: 'page', id: 'page-1' }] },
      { results: [{ object: 'page', id: 'page-3' }, { object: 'page', id: 'page-2' }, { object: 'page', id: 'page-1' }] },
      'page-2', 'page-3')
  })

  it('HubSpot snapshots the greatest deal id before delivering new deals', async () => {
    await expectBaselineThenOnlyNew(hubspotDealsEventTriggerProvider, {},
      { results: [{ id: '102' }, { id: '101' }] },
      { results: [{ id: '103' }, { id: '102' }] },
      '102', '103')
  })

  it('PostHog snapshots existing events instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(posthogEventTriggerProvider, { projectId: '123' },
      [{ uuid: 'event-2' }, { uuid: 'event-1' }],
      [{ uuid: 'event-3' }, { uuid: 'event-2' }, { uuid: 'event-1' }],
      'event-2', 'event-3')
  })

  it('Split snapshots existing splits instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(splitEventTriggerProvider, {},
      { objects: [{ name: 'split-2' }, { name: 'split-1' }] },
      { objects: [{ name: 'split-3' }, { name: 'split-2' }, { name: 'split-1' }] },
      'split-2', 'split-3')
  })

  it('Linear snapshots existing projects instead of replaying them', async () => {
    await expectBaselineThenOnlyNew(linearProjectsEventTriggerProvider, {},
      { data: { projects: { nodes: [{ id: 'project-2' }, { id: 'project-1' }] } } },
      { data: { projects: { nodes: [{ id: 'project-3' }, { id: 'project-2' }, { id: 'project-1' }] } } },
      'project-2', 'project-3')
  })

  it('Monday snapshots existing updates before delivering new updates', async () => {
    await expectBaselineThenOnlyNew(mondayUpdatesEventTriggerProvider, {},
      { data: { updates: [{ id: '202' }, { id: '201' }] } },
      { data: { updates: [{ id: '203' }, { id: '202' }, { id: '201' }] } },
      '202', '203')
  })

  it('Freshdesk snapshots existing tickets before delivering new tickets', async () => {
    await expectBaselineThenOnlyNew(freshdeskTicketsEventTriggerProvider, {},
      [{ id: 302 }, { id: 301 }],
      [{ id: 303 }, { id: 302 }, { id: 301 }],
      '302', '303')
  })
})
