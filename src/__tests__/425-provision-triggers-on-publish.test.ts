import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { provisionTriggersForPublish } from '@/services/workflow-publish'
import { createFakeDb, type Tables } from './session-route-fixture'

const original = { from: (supabaseAdmin as any).from, rpc: (supabaseAdmin as any).rpc }
const tables: Tables = {}
beforeAll(() => { const fake = createFakeDb(tables); (supabaseAdmin as any).from = fake.from; (supabaseAdmin as any).rpc = fake.rpc })
afterAll(() => { (supabaseAdmin as any).from = original.from; (supabaseAdmin as any).rpc = original.rpc })
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k]
  Object.assign(tables, {
    [TABLES.workflow_event_triggers]: [], [TABLES.workflow_schedules]: [],
    [TABLES.organizations]: [{ id: 'org-1', plan: 'pro' }],
    [TABLES.projects]: [{ id: 'p1', org_id: 'org-1' }],
    [TABLES.workflows]: [{ id: 'wf-1', project_id: 'p1', is_active: true }],
  })
})

const rss = { nodes: [{ id: 'rss', type: 'rss_trigger', position: { x: 0, y: 0 }, data: { feedUrl: 'https://example.com/feed.xml', pollIntervalSeconds: 300 } }], edges: [], variables: [] }
const schedule = { nodes: [{ id: 'sch', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '0 9 * * *', timezone: 'UTC' } }], edges: [], variables: [] }

describe('publishing provisions the workflow triggers', () => {
  test('an rss_trigger workflow gets an enabled RSS subscription', async () => {
    const warnings = await provisionTriggersForPublish({ workflowId: 'wf-1', orgId: 'org-1', userId: 'u1', definition: rss })
    expect(warnings).toEqual([])
    expect(tables[TABLES.workflow_event_triggers]).toEqual([expect.objectContaining({ workflow_id: 'wf-1', node_id: 'rss', integration: 'rss', event: 'new_item', enabled: true })])
  })
  test('a schedule_trigger workflow gets its schedule', async () => {
    await provisionTriggersForPublish({ workflowId: 'wf-1', orgId: 'org-1', userId: 'u1', definition: schedule })
    expect(tables[TABLES.workflow_schedules]).toHaveLength(1)
  })
  test('a workflow without trigger nodes touches nothing', async () => {
    expect(await provisionTriggersForPublish({ workflowId: 'wf-1', orgId: 'org-1', userId: 'u1', definition: { nodes: [], edges: [] } })).toEqual([])
    expect(tables[TABLES.workflow_event_triggers]).toHaveLength(0); expect(tables[TABLES.workflow_schedules]).toHaveLength(0)
  })
  test('publishing twice does not duplicate the subscription', async () => {
    for (let i = 0; i < 2; i++) await provisionTriggersForPublish({ workflowId: 'wf-1', orgId: 'org-1', userId: 'u1', definition: rss })
    expect(tables[TABLES.workflow_event_triggers]).toHaveLength(1)
  })
  test('a database failure becomes a warning and never throws, so the publish itself is not failed', async () => {
    ;(supabaseAdmin as any).from = () => { throw new Error('database down') }
    try {
      const warnings = await provisionTriggersForPublish({ workflowId: 'wf-1', orgId: 'org-1', userId: 'u1', definition: rss })
      expect(warnings.join(' ')).toContain('Publish again to retry')
    } finally { (supabaseAdmin as any).from = createFakeDb(tables).from }
  })
})
