// Runs ONE real polling trigger through the real poller: the real provider, the real credential reading, the real
// cursor handling and the real "start a workflow run" call, with only the database, the network and the clock faked.
// Identical copies of this file may exist on several branches on purpose (so each can merge alone).

import { setSystemTime } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { clearFeatureFlagCache } from '@/lib/feature-flags'
import { encryptCredential } from '@/services/credential-vault'
import { runDueEventTriggers } from '@/services/event-trigger-poller'
import { EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { createFakeSupabaseFrom, type FakeRow } from '../supabase-mock'
import type { WorkflowDefinition } from '@/lib/types'

const ORG = 'org-e2e'
const PROJECT = 'proj-e2e'
const WORKFLOW = 'wf-e2e'
const TRIGGER = 'trig-e2e'
const CREDENTIAL = 'cred-e2e'

export interface PollerE2EInput {
  integration: string
  event: string
  config?: Record<string, unknown>
  /** The trigger's stored cursor, or null for the first (baseline) poll. */
  cursor: unknown
  /** Omit for a connection-free trigger such as RSS. */
  credential?: { authType: 'api_key' | 'oauth2'; data: Record<string, unknown> }
  /** The canvas node type; defaults to the generic event_trigger. RSS uses rss_trigger. */
  nodeType?: string
  /** Overrides the node's data (for rss_trigger: feedUrl). */
  nodeData?: Record<string, unknown>
  /** Answers every outbound request the provider (or a token exchange) makes. */
  respond: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Response | Promise<Response>
  /** Fixed clock for the run. */
  now: string
}

export interface RecordedRequest { url: string; method: string; headers: Record<string, string>; body: string }

interface FakeBuilder { [key: string]: unknown; matchRows: () => FakeRow[]; gte: (field: string, value: unknown) => FakeBuilder }
const fieldOf = (row: FakeRow, path: string): unknown => path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined), row)

function fakeFrom(rowsByTable: Record<string, FakeRow[]>) {
  const baseFrom = createFakeSupabaseFrom(rowsByTable)
  return (table: string) => {
    const builder = baseFrom(table) as unknown as FakeBuilder
    const gteFilters: Array<[string, unknown]> = []
    const original = builder.matchRows.bind(builder)
    builder.matchRows = () => original().filter(row => gteFilters.every(([field, value]) => {
      const actual = fieldOf(row, field)
      return typeof actual === 'string' && typeof value === 'string' ? actual >= value : Number(actual) >= Number(value)
    }))
    builder.gte = (field: string, value: unknown) => { gteFilters.push([field, value]); return builder }
    return builder
  }
}

export function startPollerE2E(input: PollerE2EInput) {
  const nodeData = input.nodeData ?? { label: 'Event Trigger', integration: input.integration, event: input.event, credentialId: CREDENTIAL, config: input.config ?? {}, pollIntervalSeconds: 300, enabled: true }
  const definition = {
    nodes: [{ id: 'node-1', type: input.nodeType ?? 'event_trigger', position: { x: 0, y: 0 }, data: nodeData }, { id: 'step-1', type: 'http_request', position: { x: 100, y: 0 }, data: {} }],
    edges: [{ id: 'e1', source: 'node-1', target: 'step-1' }],
  } as unknown as WorkflowDefinition
  const tables: Record<string, FakeRow[]> = {
    [TABLES.organizations]: [{ id: ORG, plan: 'pro', subscription_status: 'active', current_period_end: null, plan_code: null, settings: { feature_flags: { execution_enabled: true } } }],
    [TABLES.projects]: [{ id: PROJECT, org_id: ORG }],
    [TABLES.workflows]: [{ id: WORKFLOW, project_id: PROJECT, is_active: true, is_valid: true, version: 1, definition }],
    [TABLES.credentials]: !input.credential ? [] : [{ id: CREDENTIAL, project_id: PROJECT, integration_id: input.integration, encrypted_data: encryptCredential(input.credential.data), auth_type: input.credential.authType, is_valid: true }],
    [TABLES.executions]: [],
    [TABLES.workflow_event_triggers]: [{
      id: TRIGGER, workflow_id: WORKFLOW, org_id: ORG, node_id: 'node-1', integration: input.integration, event: input.event, credential_id: input.credential ? CREDENTIAL : null,
      config: input.config ?? {}, enabled: true, poll_interval_seconds: 300, cursor: input.cursor, next_poll_at: input.now, last_polled_at: null,
      last_error: null, consecutive_failures: 0, claimed_at: input.now, claimed_for: null, claim_token: '33333333-3333-3333-3333-333333333333',
    }],
  }
  const patchable = supabaseAdmin as unknown as { from: unknown; rpc: unknown }
  const saved = { from: patchable.from, rpc: patchable.rpc, fetch: globalThis.fetch }
  patchable.from = fakeFrom(tables)
  patchable.rpc = async (name: string) => name === 'claim_due_event_triggers'
    ? { data: tables[TABLES.workflow_event_triggers].filter(row => row.enabled === true && row.claim_token).map(row => ({ ...row })), error: null }
    : { data: null, error: null }
  clearFeatureFlagCache()
  setSystemTime(new Date(input.now))

  const requests: RecordedRequest[] = []
  globalThis.fetch = (async (target: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers as HeadersInit | undefined).forEach((value, key) => { headers[key] = value })
    const record = { url: String(target), method: String(init?.method || 'GET'), headers, body: typeof init?.body === 'string' ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : '' }
    requests.push(record)
    return input.respond(record.url, record)
  }) as unknown as typeof fetch

  const started: Record<string, unknown>[] = []
  const startExecutionFn = async (params: Record<string, unknown>) => { started.push(params); return `exec-${started.length}` }
  const trigger = () => tables[TABLES.workflow_event_triggers][0]
  const credential = () => tables[TABLES.credentials][0]

  return {
    requests, started, trigger, credential,
    /** One scheduler tick: claim the trigger and run it. */
    async poll() {
      Object.assign(trigger(), { enabled: trigger().enabled, claim_token: '33333333-3333-3333-3333-333333333333', claimed_at: input.now })
      await runDueEventTriggers({ providers: EVENT_TRIGGER_PROVIDERS, startExecutionFn })
    },
    done() {
      patchable.from = saved.from
      patchable.rpc = saved.rpc
      globalThis.fetch = saved.fetch
      setSystemTime()
      clearFeatureFlagCache()
    },
  }
}

export const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
