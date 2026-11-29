import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Contract test for the live floor + tool-call trails increment:
// migration 0185 (tool_calls column, realtime publication, read grants),
// the structured per-desk tool trail in the run lifecycle, the realtime
// hook with debounced refresh and the polling fallback, and the Office
// Activity tool-call rendering.

const ROOT = process.cwd()

function read(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8')
}

describe('office floor — migration 0185 (live updates + tool trails)', () => {
  const migration = read('supabase/migrations/0185_office_floor_live_and_tool_trails.sql')

  test('desk events gain a structured tool_calls column', () => {
    expect(migration).toContain('add column if not exists tool_calls jsonb not null default')
  })

  test('every office table joins the supabase_realtime publication', () => {
    for (const table of ['departments', 'rooms', 'desks', 'agents', 'runs', 'desk_events', 'knowledge_stations', 'state']) {
      expect(migration).toContain(`alter publication supabase_realtime add table public.virtual_office_${table}`)
    }
  })

  test('publication handling is idempotent (duplicate_object guarded)', () => {
    expect(migration).toContain('exception when duplicate_object then null')
    expect(migration).toContain("pg_publication where pubname = 'supabase_realtime'")
  })

  test('authenticated receives read-only grants for realtime RLS checks', () => {
    expect(migration).toContain('grant select on')
    expect(migration).toContain('to authenticated')
    // Writes stay service-role only: no grant all to authenticated.
    expect(migration).not.toContain('grant all on public.virtual_office_departments to authenticated')
  })
})

describe('office floor — per-desk tool-call trail', () => {
  const runs = read('src/services/virtual-office/office-runs.ts')
  const store = read('src/services/virtual-office/floor-store.ts')
  const types = read('src/lib/office-types.ts')

  test('office types model structured tool calls on desk events', () => {
    expect(types).toContain('export interface OfficeToolCall')
    expect(types).toContain('tool: string')
    expect(types).toContain("status: 'ok' | 'error'")
    expect(types).toContain('toolCalls: OfficeToolCall[]')
  })

  test('the run lifecycle records the desks real tool invocations', () => {
    // DESK-01 triage
    expect(runs).toContain("'intake.parse_email'")
    expect(runs).toContain("'spam.filter'")
    expect(runs).toContain("'intent.classify'")
    // DESK-02 research
    expect(runs).toContain("'crm.lookup_sender'")
    expect(runs).toContain("'crm.enrich'")
    // Shared Archive pulses
    expect(runs).toContain("'archive.search'")
    // DESK-03 draft
    expect(runs).toContain("'draft.compose'")
    // DESK-04 dispatch after approval
    expect(runs).toContain("'email.send_external'")
    expect(runs).toContain("'crm.write'")
    expect(runs).toContain("'billing.record'")
  })

  test('tool trails are sanitized and persisted with each event', () => {
    expect(runs).toContain('sanitizeToolCalls')
    expect(runs).toContain('tool_calls: sanitizeToolCalls(input.toolCalls)')
  })

  test('archive pulses are attributed to the querying desk', () => {
    // The shared desk stages pass the desk through to pulseKnowledgeStation.
    expect((runs.match(/\{ id: desk\.id, code: desk\.deskCode \}/g) || []).length).toBeGreaterThanOrEqual(3)
    expect(runs).toContain('desk?: { id: string; code: string }')
  })

  test('event mapping selects and surfaces tool calls to the client', () => {
    expect(store).toContain('payload,tool_calls,actor')
    expect(store).toContain('mapToolCalls')
    expect(store).toContain('toolCalls: mapToolCalls(row.tool_calls)')
  })
})

describe('office floor — live updates', () => {
  const hook = read('src/components/office/floor/use-office-realtime.ts')
  const floorHook = read('src/components/office/floor/use-office-floor.ts')
  const page = read('src/components/office/office-page.tsx')
  const tabs = read('src/components/office/office-tabs.tsx')

  test('realtime hook subscribes to postgres_changes on the office tables', () => {
    expect(hook).toContain("'postgres_changes'")
    expect(hook).toContain("'virtual_office_desks'")
    expect(hook).toContain("'virtual_office_runs'")
    expect(hook).toContain("'virtual_office_desk_events'")
    expect(hook).toContain("'virtual_office_knowledge_stations'")
  })

  test('subscription is env-guarded, token-authorized and cleaned up', () => {
    expect(hook).toContain('NEXT_PUBLIC_SUPABASE_URL')
    expect(hook).toContain('NEXT_PUBLIC_SUPABASE_ANON_KEY')
    expect(hook).toContain('setAuth')
    expect(hook).toContain('removeChannel')
    expect(hook).toContain('onAccessTokenChange')
  })

  test('refresh bursts are debounced', () => {
    expect(hook).toContain('INVALIDATE_DEBOUNCE_MS')
    expect(hook).toContain('clearTimeout(debounceTimer)')
  })

  test('the floor keeps polling as the fallback and exposes live state', () => {
    expect(floorHook).toContain('POLL_INTERVAL_MS')
    expect(floorHook).toContain('useOfficeRealtime')
    expect(floorHook).toContain('void refresh(true)')
    expect(floorHook).toContain('live,')
  })

  test('the status bar shows a live/polling indicator', () => {
    expect(page).toContain('office-live-indicator')
    expect(page).toContain("live ? 'Live' : 'Polling'")
  })

  test('Office Activity renders expandable per-desk tool-call rows', () => {
    expect(tabs).toContain('toolCalls')
    expect(tabs).toContain('Hide tool calls')
    expect(tabs).toContain('tool call')
    expect(tabs).toContain('<Wrench')
  })

  test('still no 3D anywhere in the office frontend', () => {
    const all = page + tabs + floorHook + hook
    expect(all).not.toMatch(/rotateX|rotateY|perspective|preserve-3d/i)
  })
})
