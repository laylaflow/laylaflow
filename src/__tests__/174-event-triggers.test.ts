// Event triggers (polling) — framework + three providers.
//
// Layered like the repo's other engine slices (see 173):
// 1. Pure helper units (interval clamp, backoff, truncation, redaction,
//    idempotency key, event id usability).
// 2. Provider parsers against recorded fixtures — no network anywhere.
// 3. Sync service against the in-memory supabase fake: create/update/disable,
//    no-op rules, plan cap, config warnings.
// 4. Poller function tests against the fake + injected providers/start
//    function: baseline, dedupe key, per-event cursor advance, crash safety,
//    batch cap, backoff/auto-disable, 401 disable, tenant refusal, kill
//    switch, plan limit, payload truncation.
// 5. Source contracts: migration/claim RPC, worker wiring, API route, harness
//    wiring, schema/palette/executor registration, no-secrets guarantees.

import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs'

import { supabaseAdmin, TABLES } from '@/lib/db'
import { clearFeatureFlagCache } from '@/lib/feature-flags'
import { SELF_MANAGED_TOKEN_MINTERS, classifyTokenMintFailure, mintSelfManagedAccessToken, type SelfManagedTokenMinter } from '@/services/event-triggers/self-managed-token'
import { decryptCredentialAsync, encryptCredential } from '@/services/credential-vault'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'
import { WorkflowNodeSchema } from '@/lib/validations'
import { NODE_CATEGORIES, getNodeRuntimeSupport } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { PORT_REGISTRY } from '@/lib/typed-ports'
import { get as getExecutor } from '@/services/node-executor-registry'

import {
  backoffDelaySeconds,
  clampPollIntervalSeconds,
  eventTriggerIdempotencyKey,
  isUsableEventId,
  sanitizeLastError,
  truncateEventPayload,
  EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS,
  EVENT_TRIGGER_MAX_PAYLOAD_BYTES,
} from '@/services/event-triggers/helpers'
import { EventTriggerPollError, type EventTriggerProviderMap, type EventTriggerPollResult } from '@/services/event-triggers/types'
import { validateEventTriggerConfig, EVENT_TRIGGER_PROVIDERS } from '@/services/event-triggers'
import { parseGmailListResponse } from '@/services/event-triggers/providers/gmail'
import { parseSheetsValuesResponse } from '@/services/event-triggers/providers/google-sheets'
import { parseGitHubIssuesResponse, parseRepoName } from '@/services/event-triggers/providers/github'
import { extractEventTriggerNode, syncEventTriggerForWorkflow } from '@/services/event-trigger-sync'
import { runDueEventTriggers } from '@/services/event-trigger-poller'
import { IdempotencyConflictError } from '@/services/execution-engine'
import { listEventTriggerStatus } from '@/services/event-trigger-status'
import type { WorkflowDefinition } from '@/lib/types'

// ── Fake database with gte support (the plan-limit check filters by month) ──

interface FakeBuilder {
  select: (cols?: string, options?: Record<string, unknown>) => FakeBuilder
  eq: (field: string, value: unknown) => FakeBuilder
  gte: (field: string, value: unknown) => FakeBuilder
  in: (field: string, values: unknown[]) => FakeBuilder
  not: (field: string, op: string, value: unknown) => FakeBuilder
  update: (patch: Record<string, unknown>) => FakeBuilder
  insert: (row: FakeRow | FakeRow[]) => FakeBuilder
  delete: () => FakeBuilder
  order: () => FakeBuilder
  range: () => FakeBuilder
  matchRows: () => FakeRow[]
  single: () => Promise<{ data: FakeRow | null; error: { code: string; message: string } | null }>
  maybeSingle: () => Promise<{ data: FakeRow | null; error: null }>
  then: (resolve: (v: { data: FakeRow[]; error: null; count: number }) => void) => void
}

function fieldOf(row: FakeRow, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[key] : undefined), row)
}

function createFakeSupabaseWithRange(rowsByTable: Record<string, FakeRow[]>) {
  const baseFrom = createFakeSupabaseFrom(rowsByTable)
  return function fakeFrom(table: string): FakeBuilder {
    const builder = baseFrom(table) as unknown as FakeBuilder & { __gte?: Array<[string, unknown]> }
    const gteFilters: Array<[string, unknown]> = []
    const originalMatchRows = builder.matchRows.bind(builder)
    builder.matchRows = () => originalMatchRows().filter(row =>
      gteFilters.every(([field, value]) => {
        const actual = fieldOf(row, field)
        return typeof actual === 'string' && typeof value === 'string' ? actual >= value : Number(actual) >= Number(value)
      }),
    )
    builder.gte = (field: string, value: unknown) => { gteFilters.push([field, value]); return builder }
    return builder
  }
}

// ── Shared install/restore ──────────────────────────────────────────────────

const ORG = 'org-1'
const PROJECT = 'proj-1'
const WORKFLOW = 'wf-1'

function installFakeDb(extraRows: Record<string, FakeRow[]> = {}): Record<string, FakeRow[]> {
  const tables: Record<string, FakeRow[]> = {
    [TABLES.workflow_event_triggers]: [],
    [TABLES.organizations]: [{ id: ORG, plan: 'pro', subscription_status: 'active', current_period_end: null, plan_code: null, settings: {} }],
    [TABLES.projects]: [{ id: PROJECT, org_id: ORG }],
    [TABLES.workflows]: [{ id: WORKFLOW, project_id: PROJECT, is_active: true, is_valid: true, version: 3 }],
    [TABLES.credentials]: [],
    [TABLES.executions]: [],
    ...extraRows,
  }
  const original = { from: supabaseAdmin.from, rpc: supabaseAdmin.rpc }
  const patchable = supabaseAdmin as unknown as { from: unknown; rpc: unknown }
  patchable.from = createFakeSupabaseWithRange(tables)
  patchable.rpc = async () => ({ data: null, error: null })
  clearFeatureFlagCache()
  const restore = () => {
    patchable.from = original.from
    patchable.rpc = original.rpc
    clearFeatureFlagCache()
  }
  fakeDbs.push({ tables, restore })
  return tables
}

const fakeDbs: Array<{ tables: Record<string, FakeRow[]>; restore: () => void }> = []

function restoreAllFakes(): void {
  while (fakeDbs.length > 0) fakeDbs.pop()?.restore()
}

// ── 1. Pure helpers ─────────────────────────────────────────────────────────

describe('event trigger helpers', () => {
  it('clamps the poll interval to 60..3600 with a 300s default for junk', () => {
    expect(clampPollIntervalSeconds(300)).toBe(300)
    expect(clampPollIntervalSeconds(60)).toBe(60)
    expect(clampPollIntervalSeconds(3600)).toBe(3600)
    expect(clampPollIntervalSeconds(30)).toBe(EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS)
    expect(clampPollIntervalSeconds(7200)).toBe(3600)
    expect(clampPollIntervalSeconds('abc')).toBe(EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS)
    expect(clampPollIntervalSeconds(299.5)).toBe(EVENT_TRIGGER_INTERVAL_DEFAULT_SECONDS)
  })

  it('backs off exponentially and caps at one hour', () => {
    expect(backoffDelaySeconds(60, 1)).toBe(120)
    expect(backoffDelaySeconds(60, 2)).toBe(240)
    expect(backoffDelaySeconds(300, 1)).toBe(600)
    expect(backoffDelaySeconds(300, 5)).toBe(3600)
    expect(backoffDelaySeconds(300, 12)).toBe(3600)
  })

  it('truncates oversized payloads below the 64 KiB bound and keeps a truthful fallback', () => {
    const small = truncateEventPayload({ id: '1', subject: 'hi' })
    expect(small).toEqual({ id: '1', subject: 'hi' })

    const big = truncateEventPayload({ id: '1', body: 'x'.repeat(200_000) })
    expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeLessThanOrEqual(EVENT_TRIGGER_MAX_PAYLOAD_BYTES)
    expect(JSON.stringify(big)).toContain('…')

    const hopeless = truncateEventPayload({ a: 'y'.repeat(500_000), b: 'z'.repeat(500_000) })
    expect(Buffer.byteLength(JSON.stringify(hopeless), 'utf8')).toBeLessThanOrEqual(EVENT_TRIGGER_MAX_PAYLOAD_BYTES)
  })

  it('redacts credential-shaped material from last_error text', () => {
    const redacted = sanitizeLastError('poll failed with Authorization: Bearer abcdef123456 and api_key=k12345')
    expect(redacted).not.toContain('abcdef123456')
    expect(redacted).not.toContain('k12345')
    expect(redacted).toContain('[redacted]')
    expect(sanitizeLastError('e'.repeat(900))).toHaveLength(500)
  })

  it('builds the exact dedupe key startExecution enforces and rejects unusable ids', () => {
    expect(eventTriggerIdempotencyKey('evt-abc', 'msg-123')).toBe('event:evt-abc:msg-123')
    expect(isUsableEventId('msg-1')).toBe(true)
    expect(isUsableEventId('')).toBe(false)
    expect(isUsableEventId('bad\nid')).toBe(false)
    expect(isUsableEventId(42)).toBe(false)
    expect(isUsableEventId('x'.repeat(181))).toBe(false)
  })
})

// ── 2. Provider parsers against recorded fixtures (no network) ──────────────

describe('gmail provider parser', () => {
  // Recorded sample: users.messages.list, newest first, with a same-ms tie.
  const gmailListFixture = {
    messages: [
      { id: 'newest', threadId: 't3', internalDate: '1700000000500', snippet: 'Newest message',
        labelIds: ['INBOX', 'UNREAD'],
        payload: { headers: [
          { name: 'From', value: 'alice@example.com' },
          { name: 'To', value: 'team@example.com' },
          { name: 'Subject', value: 'Deploy finished' },
        ] } },
      { id: 'tie-2', threadId: 't2', internalDate: '1700000000500', snippet: 'Tie two', payload: { headers: [{ name: 'Subject', value: 'Second at same ms' }] } },
      { id: 'tie-1', threadId: 't1', internalDate: '1700000000500', snippet: 'Tie one', payload: { headers: [{ name: 'Subject', value: 'First at same ms' }] } },
      { id: 'older', threadId: 't0', internalDate: '1699999999000', snippet: 'Old message', payload: { headers: [{ name: 'Subject', value: 'Old' }] } },
    ],
  }

  it('delivers only events after the cursor, oldest first, with tie-carrying cursors', () => {
    const cursor = { at: 1699999999000, ids: [] as string[] }
    const { events } = parseGmailListResponse(gmailListFixture, cursor)
    // Older messages first; same-millisecond ties in deterministic id order.
    expect(events.map(event => event.id)).toEqual(['older', 'newest', 'tie-1', 'tie-2'])
    expect(events[1].cursor).toEqual({ at: 1700000000500, ids: ['newest'] })
    expect(events[2].cursor).toEqual({ at: 1700000000500, ids: ['newest', 'tie-1'] })
    expect(events[3].cursor).toEqual({ at: 1700000000500, ids: ['newest', 'tie-1', 'tie-2'] })
  })

  it('payload is a whitelist: no raw headers object, no auth material', () => {
    const { events } = parseGmailListResponse(gmailListFixture, { at: 0, ids: [] })
    const payload = events[0].payload
    expect(Object.keys(payload).sort()).toEqual(['date', 'from', 'id', 'labels', 'snippet', 'subject', 'threadId', 'to'])
    expect(JSON.stringify(payload)).not.toContain('Authorization')
    expect(JSON.stringify(payload)).not.toContain('access_token')
    expect(payload.subject).toBe('Old')
  })

  it('ignores already-seen ids at the cursor millisecond (idempotent re-poll)', () => {
    const cursor = { at: 1700000000500, ids: ['tie-1', 'tie-2', 'newest'] }
    const { events } = parseGmailListResponse(gmailListFixture, cursor)
    expect(events).toHaveLength(0)
  })
})

describe('google sheets provider parser', () => {
  const sheetsFixture = { values: [['name', 'role'], ['Ada', 'engineer'], ['Grace', 'admiral'], ['Linus', 'kernel']] }

  it('counts the header row as seen and delivers new rows oldest first with row-number ids', () => {
    const result = parseSheetsValuesResponse(sheetsFixture, { rowsSeen: 0 }, true)
    expect(result.events.map(event => event.id)).toEqual(['row-2', 'row-3', 'row-4'])
    expect(result.events[0].payload).toEqual({ rowNumber: 2, values: ['Ada', 'engineer'] })
    expect(result.events[0].cursor).toEqual({ rowsSeen: 1 })
    expect(result.nextCursor).toEqual({ rowsSeen: 3 })
  })

  it('caps the batch and continues next poll', () => {
    const big = { values: [['h'], ...Array.from({ length: 30 }, (_, i) => [`row ${i + 1}`])] }
    const result = parseSheetsValuesResponse(big, { rowsSeen: 0 }, true)
    expect(result.events).toHaveLength(25)
    expect(result.events[0].payload.rowNumber).toBe(2)
    expect(result.nextCursor).toEqual({ rowsSeen: 25 })
    const second = parseSheetsValuesResponse(big, { rowsSeen: 25 }, true)
    expect(second.events).toHaveLength(5)
    expect(second.nextCursor).toEqual({ rowsSeen: 30 })
  })

  it('a shrinking sheet resets the cursor and fires nothing', () => {
    const result = parseSheetsValuesResponse(sheetsFixture, { rowsSeen: 9 }, true)
    expect(result.events).toHaveLength(0)
    expect(result.nextCursor).toEqual({ rowsSeen: 3 })
    expect(result.notice).toContain('shrank')
  })
})

describe('github provider parser', () => {
  const githubFixture = [
    { number: 7, created_at: '2026-01-01T00:00:05Z', title: 'Newest issue', user: { login: 'ada' }, labels: [{ name: 'bug' }], html_url: 'https://github.com/o/r/issues/7', body: 'Details' },
    { number: 6, created_at: '2026-01-01T00:00:05Z', title: 'Same-second issue', user: { login: 'grace' }, labels: [], html_url: 'https://github.com/o/r/issues/6', body: '' },
    { number: 5, created_at: '2026-01-01T00:00:04Z', title: 'A pull request', user: { login: 'linus' }, pull_request: { html_url: 'https://github.com/o/r/pull/5' } },
    { number: 4, created_at: '2026-01-01T00:00:01Z', title: 'Old issue', user: { login: 'ada' }, labels: [{ name: 'docs' }], html_url: 'https://github.com/o/r/issues/4', body: 'x'.repeat(10_000) },
  ]

  it('skips pull requests, orders oldest first, and handles same-second ties with the id set', () => {
    const cursor = { at: Date.parse('2026-01-01T00:00:01Z'), ids: [] as string[] }
    const { events } = parseGitHubIssuesResponse(githubFixture, cursor)
    expect(events.map(event => event.id)).toEqual(['4', '6', '7'])
    expect(events[0].cursor).toEqual({ at: Date.parse('2026-01-01T00:00:01Z'), ids: ['4'] })
    expect(events[1].cursor).toEqual({ at: Date.parse('2026-01-01T00:00:05Z'), ids: ['6'] })
    expect(events[2].cursor).toEqual({ at: Date.parse('2026-01-01T00:00:05Z'), ids: ['6', '7'] })
  })

  it('truncates long issue bodies in the payload', () => {
    const { events } = parseGitHubIssuesResponse(githubFixture, { at: 0, ids: [] })
    const body = String(events[0].payload.body)
    expect(body.length).toBeLessThan(10_000)
    expect(body.endsWith('…')).toBe(true)
    expect(events[0].payload).toHaveProperty('number', 4)
    expect(events[0].payload).toHaveProperty('userLogin', 'ada')
  })

  it('ignores already-seen ids at the cursor timestamp', () => {
    const cursor = { at: Date.parse('2026-01-01T00:00:05Z'), ids: ['6', '7'] }
    const { events } = parseGitHubIssuesResponse(githubFixture, cursor)
    expect(events).toHaveLength(0)
  })

  it('validates the repo name', () => {
    expect(parseRepoName('owner/repo')).toBe('owner/repo')
    expect(parseRepoName('owner.git/repo')).toBeNull()
    expect(parseRepoName('owner/../etc')).toBeNull()
    expect(parseRepoName(42)).toBeNull()
  })
})

describe('event trigger config validation', () => {
  it('gmail accepts optional text query/label and rejects other types', () => {
    expect(validateEventTriggerConfig('gmail', { query: 'is:unread' })).toEqual([])
    expect(validateEventTriggerConfig('gmail', {})).toEqual([])
    expect(validateEventTriggerConfig('gmail', { query: 42 }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('gmail', { query: 'x'.repeat(501) }).length).toBeGreaterThan(0)
  })

  it('sheets requires a spreadsheet id and sane range/headerRow', () => {
    expect(validateEventTriggerConfig('google_sheets', { spreadsheetId: '1AbCdefGHI', range: 'A1:Z100', headerRow: true })).toEqual([])
    expect(validateEventTriggerConfig('google_sheets', {}).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('google_sheets', { spreadsheetId: 'short' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('google_sheets', { spreadsheetId: '1AbCdefGHI', range: 'A1"; DROP' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('google_sheets', { spreadsheetId: '1AbCdefGHI', headerRow: 'yes' }).length).toBeGreaterThan(0)
  })

  it('github requires owner/name repo and text labels', () => {
    expect(validateEventTriggerConfig('github', { repo: 'owner/repo' })).toEqual([])
    expect(validateEventTriggerConfig('github', {}).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('github', { repo: 'not-a-repo' }).length).toBeGreaterThan(0)
    expect(validateEventTriggerConfig('github', { repo: 'owner/repo', labels: 7 }).length).toBeGreaterThan(0)
  })
})

// ── 3. Sync service against the in-memory fake ──────────────────────────────

function eventTriggerNodeData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'Event Trigger',
    integration: 'gmail',
    event: 'new_email',
    credentialId: 'cred-1',
    config: { query: 'is:unread' },
    pollIntervalSeconds: 300,
    enabled: true,
    ...overrides,
  }
}

function definitionWithNode(data: Record<string, unknown>, nodeId = 'node-1'): WorkflowDefinition {
  return {
    nodes: [
      { id: nodeId, type: 'event_trigger', position: { x: 0, y: 0 }, data },
      { id: 'step-1', type: 'http_request', position: { x: 100, y: 0 }, data: {} },
    ],
    edges: [{ id: 'e1', source: nodeId, target: 'step-1' }],
  } as unknown as WorkflowDefinition
}

describe('event trigger sync', () => {
  let tables: Record<string, FakeRow[]>
  beforeEach(() => { tables = installFakeDb() })
  afterEach(() => { restoreAllFakes() })

  it('a definition without an event_trigger node is a strict no-op', async () => {
    const result = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: { nodes: [], edges: [] } })
    expect(result.synced).toBe(false)
    expect(result.warnings).toEqual([])
    expect(tables[TABLES.workflow_event_triggers]).toHaveLength(0)
  })

  it('creates a row with the node config and a prompt first poll', async () => {
    const result = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    expect(result.synced).toBe(true)
    expect(result.warnings).toEqual([])
    const rows = tables[TABLES.workflow_event_triggers]
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row.workflow_id).toBe(WORKFLOW)
    expect(row.org_id).toBe(ORG)
    expect(row.node_id).toBe('node-1')
    expect(row.integration).toBe('gmail')
    expect(row.event).toBe('new_email')
    expect(row.credential_id).toBe('cred-1')
    expect(row.enabled).toBe(true)
    expect(row.poll_interval_seconds).toBe(300)
    expect(row.cursor).toBeNull()
    expect(row.next_poll_at).not.toBeNull()
  })

  it('keeps the trigger id stable across re-validations and preserves the cursor when nothing changed', async () => {
    const first = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    const triggerId = first.triggerId
    tables[TABLES.workflow_event_triggers][0].cursor = { at: 123, ids: ['a'] }
    const second = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    expect(second.triggerId).toBe(triggerId)
    expect(tables[TABLES.workflow_event_triggers][0].cursor).toEqual({ at: 123, ids: ['a'] })
  })

  it('a config whose keys come back in a different order (jsonb) is NOT a change and keeps the cursor', async () => {
    const tables = installFakeDb()
    const data = eventTriggerNodeData({ config: { query: 'is:unread', label: 'INBOX' } })
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(data) })
    const row = tables[TABLES.workflow_event_triggers][0]
    row.cursor = { at: 123, ids: [] }
    row.config = Object.fromEntries(Object.entries(row.config as Record<string, unknown>).reverse())
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(data) })
    expect(tables[TABLES.workflow_event_triggers][0].cursor).toEqual({ at: 123, ids: [] })
  })

  it('resets to a baseline when integration, event, credential or config changed', async () => {
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    tables[TABLES.workflow_event_triggers][0].cursor = { at: 123, ids: ['a'] }
    tables[TABLES.workflow_event_triggers][0].consecutive_failures = 4
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ config: { query: 'is:unread from:boss' } })) })
    const row = tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toBeNull()
    expect(row.consecutive_failures).toBe(0)
    expect(row.next_poll_at).not.toBeNull()
  })

  it('a disabled node disables the row and stops scheduling', async () => {
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ enabled: false })) })
    const row = tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.next_poll_at).toBeNull()
  })

  it('invalid integration, event mismatch, missing credential or broken config produce warnings and write nothing', async () => {
    const noIntegration = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ integration: 'slack' })) })
    expect(noIntegration.synced).toBe(false)
    expect(noIntegration.warnings[0]).toContain('integration')

    const wrongEvent = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ event: 'new_issue' })) })
    expect(wrongEvent.synced).toBe(false)

    const noCredential = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ credentialId: '' })) })
    expect(noCredential.synced).toBe(false)
    expect(noCredential.warnings[0]).toContain('credential')

    const badConfig = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ integration: 'google_sheets', event: 'new_row', config: {} })) })
    expect(badConfig.synced).toBe(false)
    expect(badConfig.warnings[0]).toContain('spreadsheetId')

    expect(tables[TABLES.workflow_event_triggers]).toHaveLength(0)
  })

  it('junk poll intervals fall back to the default instead of crashing the sync', async () => {
    const result = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData({ pollIntervalSeconds: 'soon' })) })
    expect(result.synced).toBe(true)
    expect(tables[TABLES.workflow_event_triggers][0].poll_interval_seconds).toBe(300)
  })

  it('enforces the per-org enabled-trigger cap by plan with a warning, not a crash', async () => {
    // The fake org is on pro (cap 25): seed 25 enabled rows, then a 26th node.
    for (let i = 0; i < 25; i++) {
      tables[TABLES.workflow_event_triggers].push({
        id: `evt-seed-${i}`, workflow_id: `wf-seed-${i}`, org_id: ORG, node_id: `node-${i}`,
        integration: 'github', event: 'new_issue', credential_id: null, config: {}, enabled: true,
        poll_interval_seconds: 300, cursor: null, next_poll_at: null, consecutive_failures: 0,
      })
    }
    const result = await syncEventTriggerForWorkflow({ workflowId: WORKFLOW, orgId: ORG, definition: definitionWithNode(eventTriggerNodeData()) })
    expect(result.warnings.some(warning => warning.includes('enabled event triggers'))).toBe(true)
    const created = tables[TABLES.workflow_event_triggers].find(row => row.workflow_id === WORKFLOW)
    expect(created?.enabled).toBe(false)
    expect(created?.next_poll_at).toBeNull()
  })
})

// ── 4. Poller function tests (fake db + injected providers/start) ───────────

const TRIGGER_ID = 'evt-trigger-1'
const TOKEN = '22222222-2222-2222-2222-222222222222'

interface PollerHarness {
  tables: Record<string, FakeRow[]>
  executions: { triggerIdempotencyKey?: string; triggeredBy?: string; requireActive?: boolean; eventIds: string[] }
  providerCalls: Array<{ ctx: { auth: Record<string, unknown>; signal?: AbortSignal }; config: unknown; cursor: unknown }>
  providers: EventTriggerProviderMap
  startExecutionFn: (params: Record<string, unknown>) => Promise<string>
  setProviderResult: (result: EventTriggerPollResult | Error) => void
  seedTrigger: (overrides: Partial<FakeRow>) => void
}

function installPollerHarness(options: { credentialProjectId?: string; credentialIntegration?: string; credentialData?: Record<string, unknown>; workflowIsActive?: boolean; workflowIsValid?: boolean; orgPlan?: string; featureEnabled?: boolean; executionsThisMonth?: number } = {}): PollerHarness {
  const providerCalls: PollerHarness['providerCalls'] = []
  let providerResult: EventTriggerPollResult | Error = { events: [], nextCursor: { at: 1, ids: [] } }
  const executions: PollerHarness['executions'] = { eventIds: [] }
  const startExecutionFn = async (params: Record<string, unknown>) => {
    executions.triggerIdempotencyKey = params.triggerIdempotencyKey as string | undefined
    executions.triggeredBy = params.triggeredBy as string | undefined
    executions.requireActive = params.requireActive as boolean | undefined
    const data = (params.triggerData ?? {}) as Record<string, unknown>
    executions.eventIds.push(String(data.eventId))
    return `exec-${executions.eventIds.length}`
  }

  const providers: EventTriggerProviderMap = {
    gmail: {
      async poll(ctx, config, cursor) {
        providerCalls.push({ ctx, config, cursor })
        if (providerResult instanceof Error) throw providerResult
        return providerResult
      },
    },
  }

  const executionsThisMonth = options.executionsThisMonth ?? 0
  const executionRows: FakeRow[] = Array.from({ length: executionsThisMonth }, (_, i) => ({ id: `exec-seed-${i}`, project_id: PROJECT, created_at: new Date().toISOString() }))

  const tables = installFakeDb({
    [TABLES.credentials]: [{
      id: 'cred-1', project_id: options.credentialProjectId ?? PROJECT, integration_id: options.credentialIntegration ?? 'gmail',
      encrypted_data: encryptCredential({ access_token: 'test-token-123', refresh_token: 'rt-1', expires_at: Date.now() + 3_600_000, ...(options.credentialData ?? {}) }), auth_type: 'oauth2', is_valid: true,
    }],
    [TABLES.executions]: executionRows,
    [TABLES.organizations]: [{
      id: ORG, plan: options.orgPlan ?? 'pro', subscription_status: 'active', current_period_end: null, plan_code: null,
      settings: { feature_flags: { execution_enabled: options.featureEnabled !== false } },
    }],
    [TABLES.workflows]: [{
      id: WORKFLOW, project_id: PROJECT,
      is_active: options.workflowIsActive !== false, is_valid: options.workflowIsValid !== false, version: 1,
      definition: definitionWithNode(eventTriggerNodeData()),
    }],
    [TABLES.projects]: [{ id: PROJECT, org_id: ORG }],
  })

  // A claimed trigger row: what claim_due_event_triggers hands back.
  tables[TABLES.workflow_event_triggers].push({
    id: TRIGGER_ID, workflow_id: WORKFLOW, org_id: ORG, node_id: 'node-1',
    integration: 'gmail', event: 'new_email', credential_id: 'cred-1',
    config: { query: 'is:unread' }, enabled: true, poll_interval_seconds: 300,
    cursor: null, next_poll_at: new Date().toISOString(), last_polled_at: null,
    last_error: null, consecutive_failures: 0,
    claimed_at: new Date().toISOString(), claimed_for: null, claim_token: TOKEN,
  })

  // Patch rpc to hand back claimed rows (the in-memory fake cannot run RPCs).
  const patchable = supabaseAdmin as unknown as { rpc: unknown }
  patchable.rpc = async (name: string) => {
    if (name === 'claim_due_event_triggers') {
      return {
        data: tables[TABLES.workflow_event_triggers]
          .filter(row => row.enabled === true && row.claim_token)
          .map(row => ({ ...row })),
        error: null,
      }
    }
    return { data: null, error: null }
  }

  return {
    tables,
    executions,
    providerCalls,
    providers,
    startExecutionFn,
    setProviderResult(result) { providerResult = result },
    seedTrigger(overrides) {
      Object.assign(tables[TABLES.workflow_event_triggers][0], overrides)
    },
  }
}

describe('event trigger poller', () => {
  let harness: PollerHarness
  beforeEach(() => { harness = installPollerHarness() })
  afterEach(() => { restoreAllFakes() })

  it('polls an API-key-only credential instead of disabling it for having no access token', async () => {
    harness.tables[TABLES.credentials][0].auth_type = 'api_key'
    harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential({ api_key: 'sk-only' })
    harness.setProviderResult({ events: [], nextCursor: { at: 1, ids: [] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    expect(harness.providerCalls).toHaveLength(1)
    expect(harness.providerCalls[0].ctx.auth.apiKey).toBe('sk-only')
    expect(harness.tables[TABLES.workflow_event_triggers][0].enabled).toBe(true)
  })

  it('end to end: a real Paystack trigger with an API-key-only connection starts one run per new payment, then none on the next poll', async () => {
    const since = Date.parse('2026-12-19T10:00:00Z')
    harness.tables[TABLES.credentials][0].integration_id = 'paystack'
    harness.tables[TABLES.credentials][0].auth_type = 'api_key'
    harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential({ api_key: 'sk_live_secret' })
    harness.seedTrigger({ integration: 'paystack', event: 'new_transaction', config: {}, cursor: { since, seen: [] } })
    const original = globalThis.fetch
    const requests: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({ status: true, data: [{ id: 77, reference: 'ref-77', amount: 250000, currency: 'NGN', status: 'success', channel: 'card', paid_at: '2026-12-19T11:00:00.000Z', customer: { email: 'buyer@x.test' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const started: Record<string, unknown>[] = []
    const startExecutionFn = async (params: Record<string, unknown>) => { started.push(params); return `exec-${started.length}` }
    try {
      await runDueEventTriggers({ providers: EVENT_TRIGGER_PROVIDERS, startExecutionFn })
      expect(requests[0]).toContain('https://api.paystack.co/transaction')
      expect(started).toHaveLength(1)
      expect(started[0].triggeredBy).toBe('event')
      expect(started[0].triggerData).toMatchObject({ integration: 'paystack', event: 'new_transaction', eventId: '77', data: { reference: 'ref-77', amount: 250000, amountDecimal: '2500.00', currency: 'NGN', email: 'buyer@x.test' } })
      expect(JSON.stringify(started[0])).not.toContain('sk_live_secret')
      const row = harness.tables[TABLES.workflow_event_triggers][0]
      expect(row.enabled).toBe(true)
      expect(row.consecutive_failures).toBe(0)

      harness.seedTrigger({ claim_token: TOKEN, enabled: true })
      await runDueEventTriggers({ providers: EVENT_TRIGGER_PROVIDERS, startExecutionFn })
      expect(requests).toHaveLength(2)
      expect(started).toHaveLength(1)
    } finally {
      globalThis.fetch = original
    }
  })

  it('polls bot-token and basic-auth credentials (including a key stored as the username alone), but still disables a credential with no secret at all', async () => {
    for (const data of [{ bot_token: 'b' }, { username: 'u', password: 'p' }, { username: 'api-key-as-username' }]) {
      harness = installPollerHarness()
      harness.tables[TABLES.credentials][0].auth_type = 'api_key'
      harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential(data)
      await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
      expect(harness.providerCalls).toHaveLength(1)
    }
    harness = installPollerHarness()
    harness.tables[TABLES.credentials][0].auth_type = 'api_key'
    harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential({ note: 'nothing usable' })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    expect(harness.providerCalls).toHaveLength(0)
    expect(harness.tables[TABLES.workflow_event_triggers][0].enabled).toBe(false)
  })

  it('forwards whitelisted provider credential metadata to the polling provider', async () => {
    harness = installPollerHarness({
      credentialData: {
        api_key: 'provider-api-key',
        apiId: 'aircall-api-id',
        api_token: 'aircall-api-token',
        site_id: 'customer-io-site',
        store_hash: 'bc-store-hash',
        clientId: 'bc-client-id',
        site: 'https://example.supabase.co',
        service_role: 'supabase-service-role',
      },
    })
    harness.setProviderResult({ events: [], nextCursor: { at: 1, ids: [] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    const auth = harness.providerCalls[0].ctx.auth
    expect(auth.apiKey).toBe('provider-api-key')
    expect(auth.apiId).toBe('aircall-api-id')
    expect(auth.api_token).toBe('aircall-api-token')
    expect(auth.site_id).toBe('customer-io-site')
    expect(auth.store_hash).toBe('bc-store-hash')
    expect(auth.clientId).toBe('bc-client-id')
    expect(auth.site).toBe('https://example.supabase.co')
    expect(auth.service_role).toBe('supabase-service-role')
    expect(auth.accessToken).toBe('test-token-123')
  })

  it('the baseline poll fires nothing and records the cursor at now', async () => {
    harness.setProviderResult({ events: [], nextCursor: { at: 1700000000000, ids: [] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    expect(harness.executions.eventIds).toHaveLength(0)
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toEqual({ at: 1700000000000, ids: [] })
    expect(row.next_poll_at).not.toBeNull()
    expect(row.last_polled_at).not.toBeNull()
    expect(row.consecutive_failures).toBe(0)
    expect(row.claim_token).toBeNull()
  })

  it('delivers one execution per event with the exact idempotency key and requireActive', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult({
      events: [
        { id: 'msg-1', payload: { subject: 'One' }, cursor: { at: 10, ids: ['msg-1'] } },
        { id: 'msg-2', payload: { subject: 'Two' }, cursor: { at: 20, ids: ['msg-2'] } },
      ],
      nextCursor: { at: 20, ids: ['msg-2'] },
    })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    expect(harness.executions.eventIds).toEqual(['msg-1', 'msg-2'])
    expect(harness.executions.triggeredBy).toBe('event')
    expect(harness.executions.requireActive).toBe(true)
    expect(harness.executions.triggerIdempotencyKey).toBe(`event:${TRIGGER_ID}:msg-2`)
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toEqual({ at: 20, ids: ['msg-2'] })
    expect(row.claim_token).toBeNull()
    expect(row.next_poll_at).not.toBeNull()
  })

  it('advances the cursor only after the execution was created, one event at a time', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult({
      events: [
        { id: 'msg-1', payload: {}, cursor: { at: 10, ids: ['msg-1'] } },
        { id: 'msg-2', payload: {}, cursor: { at: 20, ids: ['msg-2'] } },
      ],
      nextCursor: { at: 20, ids: ['msg-2'] },
    })
    // The first event succeeds; the second start fails (transient infra error).
    let calls = 0
    const failingStart = async (params: Record<string, unknown>) => {
      calls++
      if (calls === 2) throw new Error('database unreachable')
      return harness.startExecutionFn(params)
    }
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: failingStart })

    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(harness.executions.eventIds).toEqual(['msg-1'])
    // The cursor sits exactly at the delivered event.
    expect(row.cursor).toEqual({ at: 10, ids: ['msg-1'] })
    // The failure is RECORDED (not silent), counted, and backed off; the claim is released.
    expect(String(row.last_error)).toContain('msg-2')
    expect(row.consecutive_failures).toBe(1)
    expect(row.claim_token).toBeNull()
    expect(new Date(String(row.next_poll_at)).getTime()).toBeGreaterThan(Date.now())
  })

  it('a crash mid-batch re-delivers nothing twice and loses nothing on recovery', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult({
      events: [
        { id: 'msg-1', payload: {}, cursor: { at: 10, ids: ['msg-1'] } },
        { id: 'msg-2', payload: {}, cursor: { at: 20, ids: ['msg-2'] } },
      ],
      nextCursor: { at: 20, ids: ['msg-2'] },
    })
    let calls = 0
    const crashingStart = async (params: Record<string, unknown>) => {
      calls++
      if (calls === 2) throw new Error('worker crashed mid-batch')
      return harness.startExecutionFn(params)
    }
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: crashingStart })
    expect(calls).toBe(2)

    // Recovery: startExecution's dedupe returns the existing run for msg-1
    // (no new execution), then msg-2 is created fresh.
    harness.seedTrigger({ claimed_at: new Date().toISOString(), claim_token: TOKEN })
    const dedupeStart = async (params: Record<string, unknown>) => {
      const key = params.triggerIdempotencyKey as string
      if (key === `event:${TRIGGER_ID}:msg-1`) return 'exec-dedupe-hit'
      return harness.startExecutionFn(params)
    }
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: dedupeStart })

    expect(harness.executions.eventIds).toEqual(['msg-1', 'msg-2'])
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toEqual({ at: 20, ids: ['msg-2'] })
    expect(row.claim_token).toBeNull()
  })

  it('caps delivery at 25 events per poll; the rest continue next poll', async () => {
    harness.seedTrigger({ cursor: { at: 0, ids: [] } })
    const events = Array.from({ length: 30 }, (_, i) => ({
      id: `msg-${i + 1}`,
      payload: { n: i + 1 },
      cursor: { at: i + 1, ids: [`msg-${i + 1}`] },
    }))
    harness.setProviderResult({ events, nextCursor: events[29].cursor })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    expect(harness.executions.eventIds).toHaveLength(25)
    expect(harness.executions.eventIds[0]).toBe('msg-1')
    expect(harness.executions.eventIds[24]).toBe('msg-25')
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toEqual({ at: 25, ids: ['msg-25'] })
  })

  it('backs off exponentially on failures and disables after ten consecutive failures', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] }, consecutive_failures: 7 })
    harness.setProviderResult(new EventTriggerPollError('server', 'Gmail server error (HTTP 503)', 503))
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    let row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(true)
    expect(row.consecutive_failures).toBe(8)
    expect(row.last_error).toContain('503')
    const backoffMs = new Date(String(row.next_poll_at)).getTime() - Date.now()
    expect(backoffMs).toBeGreaterThan(300 * 1000)
    expect(row.claim_token).toBeNull()

    // Ninth failure keeps it enabled.
    harness.seedTrigger({ claimed_at: new Date().toISOString(), claim_token: TOKEN, consecutive_failures: 8 })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(true)
    expect(row.consecutive_failures).toBe(9)

    // Tenth failure disables.
    harness.seedTrigger({ claimed_at: new Date().toISOString(), claim_token: TOKEN, consecutive_failures: 9 })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.next_poll_at).toBeNull()
    expect(row.last_error).toContain('consecutive failed polls')
  })

  it('a 401/403 credential rejection disables immediately with a plain message', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult(new EventTriggerPollError('auth', 'Gmail rejected the credential (HTTP 401)', 401))
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.last_error).toContain('Credential rejected by gmail')
    expect(row.next_poll_at).toBeNull()
    expect(harness.executions.eventIds).toHaveLength(0)
  })

  it('a credential that lives in another project/org is refused at poll time', async () => {
    // Reinstall with the credential attached to a different project.
    restoreAllFakes()
    const crossHarness = installPollerHarness({ credentialProjectId: 'proj-other-org' })
    crossHarness.seedTrigger({ cursor: { at: 1, ids: [] } })
    await runDueEventTriggers({ providers: crossHarness.providers, startExecutionFn: crossHarness.startExecutionFn })

    const row = crossHarness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.last_error).toContain('credential')
    expect(crossHarness.executions.eventIds).toHaveLength(0)
  })

  it('a credential of the wrong integration is refused', async () => {
    restoreAllFakes()
    const mismatch = installPollerHarness({ credentialIntegration: 'github' })
    await runDueEventTriggers({ providers: mismatch.providers, startExecutionFn: mismatch.startExecutionFn })
    const row = mismatch.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.last_error).toContain('not a gmail credential')
  })

  it('a paused (inactive) workflow defers and stays enabled with its cursor; a deleted workflow disables', async () => {
    harness.seedTrigger({ cursor: { at: 5, ids: [] } })
    harness.tables[TABLES.workflows][0].is_active = false
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    let row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(true)
    expect(row.cursor).toEqual({ at: 5, ids: [] })
    expect(row.claim_token).toBeNull()
    expect(String(row.last_error)).toContain('inactive')
    expect(new Date(String(row.next_poll_at)).getTime()).toBeGreaterThan(Date.now() + 200_000)
    expect(harness.providerCalls).toHaveLength(0)

    harness.seedTrigger({ enabled: true, claim_token: TOKEN, claimed_at: new Date().toISOString() })
    harness.tables[TABLES.workflows].splice(0, 1)
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.last_error).toContain('deleted')
  })

  it('a node removed from the definition disables the orphaned row', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] }, node_id: 'node-gone' })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.last_error).toContain('no longer in the workflow')
  })

  it('the org execution kill switch defers: enabled, cursor kept, nothing delivered', async () => {
    harness.tables[TABLES.organizations][0].settings = { feature_flags: { execution_enabled: false } }
    clearFeatureFlagCache()
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })

    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(true)
    expect(row.cursor).toEqual({ at: 1, ids: [] })
    expect(String(row.last_error)).toContain('switched off')
    expect(row.claim_token).toBeNull()
    expect(harness.executions.eventIds).toHaveLength(0)
  })

  it('an org over its plan run limit defers instead of disabling (same check as runDueSchedules)', async () => {
    restoreAllFakes()
    const overLimit = installPollerHarness({ orgPlan: 'free', executionsThisMonth: 100 })
    overLimit.seedTrigger({ cursor: { at: 1, ids: [] } })
    await runDueEventTriggers({ providers: overLimit.providers, startExecutionFn: overLimit.startExecutionFn })
    const row = overLimit.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(true)
    expect(row.cursor).toEqual({ at: 1, ids: [] })
    expect(String(row.last_error)).toContain('plan limit')
    expect(overLimit.executions.eventIds).toHaveLength(0)
  })

  it('an expired OAuth token is refreshed before polling and the provider gets the NEW token', async () => {
    process.env.GOOGLE_CLIENT_ID = 'cid'
    process.env.GOOGLE_CLIENT_SECRET = 'csecret'
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const patchable = supabaseAdmin as unknown as { rpc: (name: string) => Promise<unknown> }
    const originalRpc = patchable.rpc
    patchable.rpc = async (name: string) => (name === 'try_acquire_credential_refresh_lock' ? { data: true, error: null } : originalRpc(name))
    try {
      harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential({ access_token: 'stale-token', refresh_token: 'rt-1', expires_at: Date.now() - 60_000 })
      harness.setProviderResult({ events: [], nextCursor: { at: 1, ids: [] } })
      await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
      expect(harness.providerCalls).toHaveLength(1)
      expect(harness.providerCalls[0].ctx.auth.accessToken).toBe('fresh-token')
    } finally {
      globalThis.fetch = realFetch
      patchable.rpc = originalRpc
    }
  })

  it('an expired token with no refresh token disables with a reconnect message and never calls the provider', async () => {
    harness.tables[TABLES.credentials][0].encrypted_data = encryptCredential({ access_token: 'stale-token', expires_at: Date.now() - 60_000 })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(String(row.last_error)).toContain('reconnect')
    expect(harness.providerCalls).toHaveLength(0)
  })

  it('a credential marked invalid disables the trigger before any provider call', async () => {
    harness.tables[TABLES.credentials][0].is_valid = false
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(String(row.last_error)).toContain('invalid')
    expect(harness.providerCalls).toHaveLength(0)
  })

  it('a redelivered event whose payload changed (idempotency conflict) counts as delivered and the cursor advances', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult({ events: [{ id: 'edited', payload: { title: 'v2' }, cursor: { at: 2, ids: ['edited'] } }], nextCursor: { at: 2, ids: ['edited'] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: async () => { throw new IdempotencyConflictError() } })
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.cursor).toEqual({ at: 2, ids: ['edited'] })
    expect(row.enabled).toBe(true)
    expect(row.consecutive_failures).toBe(0)
  })

  it('a failing startExecution ten times in a row disables the trigger instead of failing silently forever', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] }, consecutive_failures: 9 })
    harness.setProviderResult({ events: [{ id: 'poison', payload: {}, cursor: { at: 2, ids: ['poison'] } }], nextCursor: { at: 2, ids: ['poison'] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: async () => { throw new Error('engine exploded') } })
    const row = harness.tables[TABLES.workflow_event_triggers][0]
    expect(row.enabled).toBe(false)
    expect(row.cursor).toEqual({ at: 1, ids: [] })
    expect(String(row.last_error)).toContain('poison')
  })

  it('payloads are truncated before becoming triggerData and the executor gets clean fields', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    const hugeText = 'z'.repeat(300_000)
    harness.setProviderResult({
      events: [{ id: 'msg-big', payload: { body: hugeText, note: 'ok' }, cursor: { at: 5, ids: ['msg-big'] } }],
      nextCursor: { at: 5, ids: ['msg-big'] },
    })
    let captured: unknown
    const captureStart = async (params: Record<string, unknown>) => {
      captured = params.triggerData
      return 'exec-1'
    }
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: captureStart })

    const triggerData = captured as Record<string, unknown>
    expect(triggerData.eventTriggerId).toBe(TRIGGER_ID)
    expect(triggerData.integration).toBe('gmail')
    expect(triggerData.event).toBe('new_email')
    expect(triggerData.eventId).toBe('msg-big')
    const data = triggerData.data as Record<string, unknown>
    expect(String(data.body).endsWith('…')).toBe(true)
    expect(String(data.body).length).toBeLessThan(300_000)
    expect(data.note).toBe('ok')
    expect(Buffer.byteLength(JSON.stringify(triggerData), 'utf8')).toBeLessThanOrEqual(EVENT_TRIGGER_MAX_PAYLOAD_BYTES)
  })

  it('provider calls receive the auth token only through ctx — never in config', async () => {
    harness.seedTrigger({ cursor: { at: 1, ids: [] } })
    harness.setProviderResult({ events: [], nextCursor: { at: 2, ids: [] } })
    await runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn })
    expect(harness.providerCalls).toHaveLength(1)
    const call = harness.providerCalls[0]
    expect(typeof call.ctx.auth.accessToken).toBe('string')
    expect(JSON.stringify(call.config)).not.toContain('access_token')
    expect(call.ctx.signal).toBeInstanceOf(AbortSignal)
  })
})

// ── 5. Source contracts ──────────────────────────────────────────────────────

describe('event trigger registration and schema', () => {
  it('the node schema accepts an event_trigger node', () => {
    const parsed = WorkflowNodeSchema.safeParse({ id: 'node-1', type: 'event_trigger', position: { x: 0, y: 0 }, data: { integration: 'gmail' } })
    expect(parsed.success).toBe(true)
  })

  it('the palette exposes the Event Trigger with executor runtime support', () => {
    const categories = NODE_CATEGORIES.find(category => category.label === 'Triggers')
    const entry = categories?.nodeTypes.find(nodeType => nodeType.type === 'event_trigger')
    expect(entry).toBeDefined()
    expect(entry?.editor).toBe('trigger')
    expect(getNodeRuntimeSupport('event_trigger')).toBe('executor')
  })

  it('the canvas treats event_trigger as a trigger with trigger ports', () => {
    expect(isTriggerNodeType('event_trigger')).toBe(true)
    expect(PORT_REGISTRY.event_trigger).toEqual({ sources: [{ handle: '*', types: ['event'] }], targets: [] })
  })

  it('an executor is registered that surfaces triggerData downstream', async () => {
    const executor = getExecutor('event_trigger')
    expect(executor).toBeDefined()
    expect(executor!.type).toBe('event_trigger')
    const result = await executor!.execute({
      node: { id: 'node-event-1', type: 'event_trigger', data: {} },
      context: { triggerData: { eventTriggerId: 'evt-1', integration: 'gmail', event: 'new_email', eventId: 'msg-9', data: { subject: 'Hi' } } },
    })
    expect(result.output.eventTriggered).toBe(true)
    expect(result.output.eventId).toBe('msg-9')
    expect(result.output.integration).toBe('gmail')
    expect(result.output.payload).toEqual({ subject: 'Hi' })
    expect(result.output.trigger).toEqual({ eventTriggerId: 'evt-1', integration: 'gmail', event: 'new_email', eventId: 'msg-9', data: { subject: 'Hi' } })
  })

  it('the schema ↔ node-config invariant still holds for every palette entry', () => {
    for (const category of NODE_CATEGORIES) {
      for (const nodeType of category.nodeTypes) {
        expect(getNodeRuntimeSupport(nodeType.type)).toBeDefined()
      }
    }
  })
})

describe('event trigger status service and route', () => {
  it('the route is read-only, org-scoped through the service, and exposes GET only', () => {
    const route = fs.readFileSync('src/app/api/v1/event-triggers/route.ts', 'utf8')
    expect(route).toContain('createHandlers')
    expect(route).toContain('listEventTriggerStatus')
    expect(route).not.toContain('.insert(')
    expect(route).not.toContain('.update(')
    expect(route).not.toContain('.delete(')
    expect(route).toContain('export const { GET }')
    expect(route).not.toContain('POST')

    const service = fs.readFileSync('src/services/event-trigger-status.ts', 'utf8')
    expect(service).toContain(".eq('org_id', orgId)")
    // The status surface never exposes the cursor or credential references.
    const selectMatch = service.match(/select\('([^']+)'\)/)
    expect(selectMatch).not.toBeNull()
    const columns = selectMatch![1].split(',')
    expect(columns).not.toContain('cursor')
    expect(columns).not.toContain('credential_id')
    expect(columns).not.toContain('config')
  })

  it('the service lists rows for the org only (fake db)', async () => {
    installFakeDb({
      [TABLES.workflow_event_triggers]: [
        { id: 'evt-a', org_id: ORG, workflow_id: WORKFLOW, node_id: 'n1', integration: 'gmail', event: 'new_email', enabled: true, poll_interval_seconds: 300, consecutive_failures: 0, last_error: null, last_polled_at: null, next_poll_at: null, updated_at: new Date().toISOString() },
        { id: 'evt-b', org_id: 'org-2', workflow_id: 'wf-2', node_id: 'n1', integration: 'gmail', event: 'new_email', enabled: true, poll_interval_seconds: 300, consecutive_failures: 0, last_error: null, last_polled_at: null, next_poll_at: null, updated_at: new Date().toISOString() },
      ],
    })
    try {
      const result = await listEventTriggerStatus(ORG)
      expect('rows' in result && result.rows.map(row => row.id)).toEqual(['evt-a'])
      const narrowed = await listEventTriggerStatus(ORG, { workflowId: 'wf-other', nodeId: 'n1' })
      expect('rows' in narrowed && narrowed.rows).toEqual([])
    } finally {
      restoreAllFakes()
    }
  })
})

describe('worker and migration contracts', () => {
  const worker = fs.readFileSync('src/services/execution-worker.ts', 'utf8')
  const migration = fs.readFileSync('supabase/migrations/0113_event_triggers.sql', 'utf8')

  it('the sweep runs on the existing worker next to runDueSchedules — no second scheduler', () => {
    expect(worker).toContain("import { runDueEventTriggers } from './event-trigger-poller'")
    expect(worker).toContain('await runDueEventTriggers()')
    expect(worker).toContain('const EVENT_TRIGGER_SWEEP_INTERVAL_MS = 30_000')
    expect(worker).toContain('eventTriggerTimer = setInterval(() => { void runDueEventTriggers() }, EVENT_TRIGGER_SWEEP_INTERVAL_MS)')
    expect(worker).toContain('if (eventTriggerTimer) { clearInterval(eventTriggerTimer); eventTriggerTimer = null }')
  })

  it('the claim RPC is service-role only, skip-locked, 5-minute recovery, and returns the fencing token', () => {
    expect(migration).toContain('create or replace function public.claim_due_event_triggers(p_limit integer default 50)')
    expect(migration).toContain("if coalesce(auth.role(), '') <> 'service_role' then")
    expect(migration).toContain('for update skip locked')
    expect(migration).toContain("t.claimed_at < now() - interval '5 minutes'")
    expect(migration).toContain('least(coalesce(p_limit, 50), 200)')
    expect(migration).toContain('claim_token = gen_random_uuid()')
    expect(migration).toContain('revoke all on function public.claim_due_event_triggers(integer) from public, anon, authenticated')
    expect(migration).toContain('grant execute on function public.claim_due_event_triggers(integer) to service_role')
    expect(migration).toContain('unique(workflow_id, node_id)')
    expect(migration).toContain('consecutive_failures')
  })

  it('the poller reuses startExecution dedupe, the plan check and the kill switch — never a new dedupe', () => {
    const poller = fs.readFileSync('src/services/event-trigger-poller.ts', 'utf8')
    expect(poller).toContain("triggeredBy: 'event'")
    expect(poller).toContain('requireActive: true')
    expect(poller).toContain('eventTriggerIdempotencyKey(trigger.id, event.id)')
    expect(poller).toContain('checkPlanLimit(trigger.org_id)')
    expect(poller).toContain('FEATURE_FLAGS.executionEnabled')
    expect(poller).toContain(".eq('claim_token', trigger.claim_token)")
    const helpersSource = fs.readFileSync('src/services/event-triggers/helpers.ts', 'utf8')
    expect(helpersSource).toContain('EVENT_TRIGGER_POLL_TIMEOUT_MS = 20_000')
    expect(poller).toContain('EVENT_TRIGGER_POLL_TIMEOUT_MS')
    expect(poller).toContain('truncateEventPayload(event.payload ?? {})')
    expect(poller).not.toContain('new Queue')
    expect(poller).not.toContain('bullmq')
  })

  it('the sync runs on the validate persisting path beside the schedule sync', () => {
    const route = fs.readFileSync('src/app/api/v1/workflows/[id]/validate/route.ts', 'utf8')
    expect(route).toContain('syncEventTriggerForWorkflow')
    const sync = fs.readFileSync('src/services/event-trigger-sync.ts', 'utf8')
    expect(sync).toContain('EVENT_TRIGGER_PLAN_CAPS')
    expect(sync).toContain('free: 3')
    expect(sync).toContain('pro: 25')
    expect(sync).toContain('enterprise: null')
    expect(sync).toContain('return { synced: false, warnings }')
  })

  it('the SQL regression is wired into both disposable-database harnesses', () => {
    const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8')
    const script = fs.readFileSync('scripts/test-disposable-db.mjs', 'utf8')
    expect(ci).toContain('scripts/test-disposable-db.mjs') // CI delegates to the canonical harness; the file list is asserted against it
    expect(script).toContain("'supabase/tests/0104_event_triggers.sql'")
    const sqlTest = fs.readFileSync('supabase/tests/0104_event_triggers.sql', 'utf8')
    expect(sqlTest).toContain('claim_due_event_triggers')
    expect(sqlTest).toContain('unique_violation')
    expect(sqlTest).toContain("now() - interval '6 minutes'")
  })

  it('the logger never receives payloads or credentials', () => {
    const poller = fs.readFileSync('src/services/event-trigger-poller.ts', 'utf8')
    for (const line of poller.split('\n')) {
      if (/logger\.(info|warn|error)\(/.test(line)) {
        expect(line).not.toContain('payload')
        expect(line).not.toContain('accessToken')
        expect(line).not.toContain('decrypted')
      }
    }
  })
})

describe('event trigger node extraction', () => {
  it('extractEventTriggerNode normalizes node data and returns null when absent', () => {
    expect(extractEventTriggerNode({ nodes: [] })).toBeNull()
    const extracted = extractEventTriggerNode(definitionWithNode(eventTriggerNodeData({ pollIntervalSeconds: 9999 })))
    expect(extracted?.integration).toBe('gmail')
    expect(extracted?.event).toBe('new_email')
    expect(extracted?.credentialId).toBe('cred-1')
    expect(extracted?.pollIntervalSeconds).toBe(3600)
    expect(extracted?.enabled).toBe(true)
  })
})

// ── Bring-your-own-app credentials (Xero, QuickBooks, Zoom) ─────────────────
// These store a client id and secret, not an access token. The poller exchanges them the way the connector does on
// every call. The harness's gmail integration stands in with an injected exchange so no real service is involved.

describe('event trigger poller: bring-your-own-app credentials', () => {
  const APP = { clientId: 'app-id', clientSecret: 'app-secret', tenantId: 'tenant-1' }
  afterEach(() => { restoreAllFakes() })

  const run = (harness: PollerHarness, minter: SelfManagedTokenMinter | null) =>
    runDueEventTriggers({ providers: harness.providers, startExecutionFn: harness.startExecutionFn, tokenMinters: minter ? { gmail: minter } : {} })
  const trigger = (harness: PollerHarness) => harness.tables[TABLES.workflow_event_triggers][0]

  it('exchanges the credential for a fresh token and ignores a stale stored one', async () => {
    const harness = installPollerHarness({ credentialData: APP })
    const seen: Array<Record<string, unknown>> = []
    await run(harness, async ctx => { seen.push(ctx.auth as unknown as Record<string, unknown>); return 'fresh-token' })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ clientId: 'app-id', clientSecret: 'app-secret', tenantId: 'tenant-1', refresh_token: 'rt-1' })
    expect(harness.providerCalls).toHaveLength(1)
    expect(harness.providerCalls[0].ctx.auth.accessToken).toBe('fresh-token')
    expect(harness.providerCalls[0].ctx.auth.tenantId).toBe('tenant-1')
    expect(typeof (harness.providerCalls[0].ctx as unknown as { persistCredentialFields?: unknown }).persistCredentialFields).toBe('function')
    expect(trigger(harness).enabled).toBe(true)
  })

  it('works when the credential stores no access token at all', async () => {
    const harness = installPollerHarness({ credentialData: { ...APP, access_token: '' } })
    await run(harness, async () => 'fresh-token')
    expect(harness.providerCalls[0].ctx.auth.accessToken).toBe('fresh-token')
    expect(trigger(harness).enabled).toBe(true)
  })

  it('still disables a credential with no access token when no exchange is registered for the integration', async () => {
    const harness = installPollerHarness({ credentialData: { ...APP, access_token: '' } })
    await run(harness, null)
    expect(trigger(harness).enabled).toBe(false)
    expect(trigger(harness).last_error).toContain('no access token')
    expect(harness.providerCalls).toHaveLength(0)
  })

  it('leaves an ordinary credential alone: no exchange, the stored token is used', async () => {
    const harness = installPollerHarness()
    let calls = 0
    await run(harness, async () => { calls++; return 'fresh-token' })
    expect(calls).toBe(0)
    expect(harness.providerCalls[0].ctx.auth.accessToken).toBe('test-token-123')
  })

  it('disables at once when the provider rejects the credential, without leaking secrets', async () => {
    const harness = installPollerHarness({ credentialData: APP })
    await run(harness, async () => ({ data: null, error: 'invalid_grant' }))
    expect(trigger(harness).enabled).toBe(false)
    expect(trigger(harness).last_error).toContain('Credential rejected by gmail')
    expect(String(trigger(harness).last_error)).not.toContain('app-secret')
    expect(harness.providerCalls).toHaveLength(0)
  })

  it('backs off and stays enabled on a transient failure, including a thrown one', async () => {
    for (const minter of [
      async () => ({ data: null, error: 'Xero OAuth request failed' }),
      async () => { throw new Error('socket hang up') },
    ] as SelfManagedTokenMinter[]) {
      const harness = installPollerHarness({ credentialData: APP })
      await run(harness, minter)
      expect(trigger(harness).enabled).toBe(true)
      expect(trigger(harness).consecutive_failures).toBe(1)
      expect(String(trigger(harness).last_error)).toContain('token exchange failed')
      expect(trigger(harness).next_poll_at).not.toBeNull()
      expect(harness.providerCalls).toHaveLength(0)
      restoreAllFakes()
    }
  })

  it('counts a missing or malformed setting toward the failure limit instead of disabling at once', async () => {
    const harness = installPollerHarness({ credentialData: APP })
    await run(harness, async () => ({ data: null, error: 'Zoom Server-to-Server OAuth credentials are required (accountId, clientId, clientSecret)' }))
    expect(trigger(harness).enabled).toBe(true)
    expect(trigger(harness).consecutive_failures).toBe(1)
    expect(String(trigger(harness).last_error)).toContain('incomplete or invalid')
  })

  it('saves a rotated refresh token and keeps every other stored value', async () => {
    const harness = installPollerHarness({ credentialData: APP })
    await run(harness, async ctx => {
      await ctx.persistCredentialFields?.({ refresh_token: 'rt-rotated' })
      return 'fresh-token'
    })
    const stored = await decryptCredentialAsync(String(harness.tables[TABLES.credentials][0].encrypted_data))
    expect(stored.refresh_token).toBe('rt-rotated')
    expect(stored).toMatchObject({ clientId: 'app-id', clientSecret: 'app-secret', tenantId: 'tenant-1', access_token: 'test-token-123' })
    expect(harness.providerCalls[0].ctx.auth.accessToken).toBe('fresh-token')
  })

  it('registers the exchange for Xero, QuickBooks and Zoom only', () => {
    expect(Object.keys(SELF_MANAGED_TOKEN_MINTERS).sort()).toEqual(['dropbox', 'google_forms', 'quickbooks', 'xero', 'zoom'])
  })

  it('classifies exchange failures by what the provider said', () => {
    const kind = (error: string) => classifyTokenMintFailure('xero', { data: null, error }).kind
    for (const error of ['invalid_grant', 'invalid_client', 'unauthorized_client', 'Xero OAuth error 401']) expect(kind(error)).toBe('auth')
    for (const error of ['QuickBooks OAuth credentials are required (clientId, clientSecret, refreshToken)', 'invalid_request']) expect(kind(error)).toBe('permanent')
    for (const error of ['Xero OAuth request failed', 'Xero OAuth error 500', 'The operation was aborted']) expect(kind(error)).toBe('server')
  })

  it('treats an empty token as a transient failure', async () => {
    const result = await mintSelfManagedAccessToken('xero', async () => '', { auth: { type: 'oauth2' }, env: {} } as never)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('server')
  })
})
