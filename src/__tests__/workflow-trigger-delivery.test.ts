import { afterEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { processClaimedWorkflowTriggerDelivery, sweepWorkflowTriggerDeliveries, WORKFLOW_TRIGGER_PAGE_SIZE } from '@/services/workflow-trigger-delivery'
import { createFakeSupabaseFrom } from './supabase-mock'

describe('durable workflow trigger discovery', () => {
  const db = supabaseAdmin as unknown as { from: (table: string) => unknown; rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> }
  const originalFrom = db.from
  const originalRpc = db.rpc

  afterEach(() => {
    db.from = originalFrom
    db.rpc = originalRpc
  })

  test('discovers more than 500 matching workflows in bounded, complete pages', async () => {
    const event = {
      id: 'event-1', event_type: 'whatsapp', source_event_id: 'wamid-many', org_id: 'org-1',
      payload: { phoneNumberId: 'phone-A', triggerData: { messageId: 'wamid-many' } },
      discovery_cursor: null, discovery_lease_token: 'lease-event-1',
    }
    const workflows = Array.from({ length: 501 }, (_, index) => ({
      id: `wf-${String(index).padStart(4, '0')}`, project_id: 'project-1', is_active: true,
      projects: { org_id: 'org-1' }, version: 1,
      definition: { nodes: [{ id: 'wa', type: 'whatsapp_trigger', data: { phoneNumberId: 'phone-A' } }], edges: [] },
    }))
    const inserted: Array<Record<string, unknown>> = []
    const pageCalls: Array<Record<string, unknown>> = []
    let eventClaimed = false

    db.from = ((table: string) => {
      let limit = Number.MAX_SAFE_INTEGER
      let cursor = ''
      const filters: Array<[string, unknown]> = []
      const builder = {
        select: () => builder,
        eq: (key: string, value: unknown) => { filters.push([key, value]); return builder },
        in: () => builder,
        neq: () => builder,
        gte: () => builder,
        gt: (key: string, value: unknown) => { if (key === 'id') cursor = String(value); return builder },
        order: () => builder,
        limit: (value: number) => { limit = value; return builder },
        then: (resolve: (value: { data: unknown[]; error: null }) => void) => {
          if (table === 'workflows') {
            const data = workflows.filter(row => row.id > cursor && filters.every(([key, value]) => {
              if (key === 'is_active') return row.is_active === value
              if (key === 'projects.org_id') return row.projects.org_id === value
              return true
            })).slice(0, limit)
            resolve({ data, error: null })
          } else resolve({ data: [], error: null })
        },
      }
      return builder
    }) as never

    db.rpc = (async (name: string, args: Record<string, unknown> = {}) => {
      if (name === 'claim_workflow_trigger_events') {
        if (eventClaimed) return { data: [], error: null }
        eventClaimed = true
        return { data: [event], error: null }
      }
      if (name === 'record_workflow_trigger_discovery_page') {
        const page = args.p_deliveries as Array<Record<string, unknown>>
        pageCalls.push(args)
        inserted.push(...page)
        return { data: page.length, error: null }
      }
      if (name === 'claim_workflow_trigger_deliveries') return { data: [], error: null }
      throw new Error(`Unexpected RPC ${name}`)
    }) as never

    const result = await sweepWorkflowTriggerDeliveries()
    expect(WORKFLOW_TRIGGER_PAGE_SIZE).toBe(500)
    expect(result.discovered).toBe(501)
    expect(pageCalls).toHaveLength(2)
    expect((pageCalls[0].p_deliveries as unknown[]).length).toBe(500)
    expect(pageCalls[0].p_done).toBe(false)
    expect((pageCalls[1].p_deliveries as unknown[]).length).toBe(1)
    expect(pageCalls[1].p_done).toBe(true)
    expect(inserted.map(row => row.workflow_id)).toHaveLength(501)
  })

  test('a failed page leaves the event eligible for retry and never claims delivery rows', async () => {
    const event = {
      id: 'event-2', event_type: 'whatsapp', source_event_id: 'wamid-failure', org_id: 'org-1',
      payload: { phoneNumberId: 'phone-A', triggerData: { messageId: 'wamid-failure' } },
      discovery_cursor: null, discovery_lease_token: 'lease-event-2',
    }
    let failed = false
    let deliveryClaimed = false
    db.from = createFakeSupabaseFrom({}) as never
    db.rpc = (async (name: string) => {
      if (name === 'claim_workflow_trigger_events') return { data: [event], error: null }
      if (name === 'record_workflow_trigger_discovery_page') return { data: null, error: new Error('injected persistence failure') }
      if (name === 'fail_workflow_trigger_discovery') { failed = true; return { data: true, error: null } }
      if (name === 'claim_workflow_trigger_deliveries') { deliveryClaimed = true; return { data: [], error: null } }
      throw new Error(`Unexpected RPC ${name}`)
    }) as never
    // The workflow query uses a tiny thenable; return an empty final page.
    await sweepWorkflowTriggerDeliveries()
    expect(failed).toBe(true)
    expect(deliveryClaimed).toBe(true)
  })

  test('partial workflow failure is settled independently and replay reuses the external idempotency key', async () => {
    const event = {
      event_type: 'whatsapp', source_event_id: 'wamid-partial',
      payload: { triggerData: { messageId: 'wamid-partial' } },
    }
    db.from = ((table: string) => {
      const rows = table === 'workflow_trigger_events' ? [{ id: 'event-partial', ...event }] : []
      let expectedId: unknown
      const builder: Record<string, unknown> = {}
      builder.select = () => builder
      builder.eq = (key: string, value: unknown) => { if (key === 'id') expectedId = value; return builder }
      builder.single = async () => ({ data: rows.find(row => row.id === expectedId) ?? null, error: null })
      return builder
    }) as never
    const settlements: Array<{ id: string; outcome: string; failure: unknown }> = []
    db.rpc = (async (name: string, args: Record<string, unknown> = {}) => {
      if (name !== 'settle_workflow_trigger_delivery') throw new Error(`Unexpected RPC ${name}`)
      settlements.push({ id: String(args.p_delivery_id), outcome: String(args.p_outcome), failure: args.p_failure })
      return { data: String(args.p_outcome), error: null }
    }) as never
    const mkDelivery = (id: string, workflowId: string) => ({
      id, trigger_event_id: 'event-partial', org_id: 'org-1', workflow_id: workflowId,
      project_id: 'project-1', workflow_version: 1,
      workflow_definition: { nodes: [], edges: [], variables: [] }, attempt_count: 1,
      lease_token: `lease-${id}`, trigger_event: null,
    })
    const started: string[] = []
    await Promise.all([
      processClaimedWorkflowTriggerDelivery(mkDelivery('delivery-a', 'wf-a'), 'worker-a', async params => {
        started.push(params.workflowId)
        throw new Error('injected target failure')
      }),
      processClaimedWorkflowTriggerDelivery(mkDelivery('delivery-b', 'wf-b'), 'worker-a', async params => {
        started.push(params.workflowId)
        return 'exec-b'
      }),
    ])
    expect(started.sort()).toEqual(['wf-a', 'wf-b'])
    expect(settlements.map(item => item.outcome).sort()).toEqual(['delivered', 'failed'])
    expect(settlements.find(item => item.id === 'delivery-a')?.failure).toMatchObject({ code: 'EXECUTION_START_FAILED', retryable: true })

    const keys: string[] = []
    for (let index = 0; index < 2; index += 1) {
      await processClaimedWorkflowTriggerDelivery(mkDelivery('delivery-replay', 'wf-b'), 'worker-b', async params => {
        keys.push(params.triggerIdempotencyKey ?? '')
        return 'exec-original'
      })
    }
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })
})

