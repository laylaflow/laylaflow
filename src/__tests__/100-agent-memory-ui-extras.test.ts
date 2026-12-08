import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { bulkApprovable, delegationDuration, delegationStatusLabel, delegationSummary, type DelegationEntryView } from '@/lib/agent-delegation-rows'
import { parsePendingMemoryCount } from '@/lib/use-pending-memory-suggestions'
import { canManageRow, originLabel, scopeLabel, type MemoryRow } from '@/lib/agent-memory-rows'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const entry = (over: Partial<DelegationEntryView> = {}): DelegationEntryView => ({ childRunId: 'c', parentRunId: 'p', rootRunId: 'p', depth: 1, toolNames: [], status: 'completed', errorCode: null, totalTokens: 100, toolCalls: 2, startedAt: '2026-11-08T10:00:00Z', finishedAt: '2026-11-08T10:00:30Z', startedByMe: true, ...over })

describe('delegation history helpers', () => {
  test('status labels never present a refusal or failure as success', () => {
    expect(delegationStatusLabel('completed')).toBe('Completed')
    expect(delegationStatusLabel('failed')).toBe('Failed')
    expect(delegationStatusLabel('refused')).toContain('Refused')
    expect(delegationStatusLabel('running')).toBe('Running')
  })
  test('durations read plainly and bad data is not invented', () => {
    expect(delegationDuration(entry())).toBe('30s')
    expect(delegationDuration(entry({ finishedAt: '2026-11-08T10:00:00.400Z' }))).toBe('Under 1s')
    expect(delegationDuration(entry({ finishedAt: '2026-11-08T10:05:00Z' }))).toBe('5m')
    expect(delegationDuration(entry({ finishedAt: null }))).toBe('In progress')
    expect(delegationDuration(entry({ finishedAt: '2026-11-08T09:00:00Z' }))).toBe('Unknown')
  })
  test('summary counts failures and refusals and totals tokens', () => {
    expect(delegationSummary([])).toBe('No delegated runs yet.')
    expect(delegationSummary([entry(), entry({ status: 'failed', totalTokens: null }), entry({ status: 'refused', totalTokens: 50 })])).toBe('3 recent delegated runs · 2 failed or refused · 150 tokens')
  })
})

describe('bulk approval and project notes', () => {
  const row = (id: string, status: string, scope: MemoryRow['scope']) => ({ id, status, scope })
  test('only pending notes the person can manage are offered for bulk approval', () => {
    const rows = [row('a', 'pending', { kind: 'user', userId: 'me' }), row('b', 'pending', { kind: 'org' }), row('c', 'active', { kind: 'user', userId: 'me' }), row('d', 'pending', { kind: 'user', userId: 'x' })]
    const member = { id: 'me', role: 'member' }
    expect(bulkApprovable(rows, r => canManageRow(r, member)).map(r => r.id)).toEqual(['a'])
    expect(bulkApprovable(rows, r => canManageRow(r, { id: 'me', role: 'admin' })).map(r => r.id)).toEqual(['a', 'b'])
  })
  test('project scope shows the project name and falls back to the id', () => {
    expect(scopeLabel({ kind: 'project', projectId: 'p1' }, 'me', { p1: 'Billing' })).toBe('Project Billing')
    expect(scopeLabel({ kind: 'project', projectId: 'p2' }, 'me', { p1: 'Billing' })).toBe('Project p2')
    expect(scopeLabel({ kind: 'project', projectId: 'p2' })).toBe('Project p2')
  })
})

describe('agent memory page wiring for the new sections', () => {
  const page = read('src/components/settings/agent-memory-page.tsx')
  test('loads delegation history from its own route and tolerates it failing', () => {
    expect(page).toContain("'/api/v1/ai/delegation-runs'")
    expect(page).toContain('setDelegationsError(true)')
    expect(page).toContain('Delegation history could not be loaded.')
  })
  test('project notes send the chosen project and require a choice', () => {
    expect(page).toContain("{ kind: 'project', projectId }")
    expect(page).toContain('Choose a project for this note')
  })
  test('bulk approval confirms, approves one at a time with the real action and reports partial progress', () => {
    expect(page).toContain('if (!window.confirm(`Approve ${targets.length}')
    expect(page).toContain("{ action: 'approve' }")
    expect(page).toContain('before stopping')
    expect(page).toContain('bulkApprovable(groups.pending')
    expect(page).not.toContain('dangerouslySetInnerHTML')
  })
})

describe('delegation history route is read-only and session-only', () => {
  const route = read('src/app/api/v1/ai/delegation-runs/route.ts')
  test('exports GET only', () => {
    expect(route).toMatch(/export const \{ GET \} = createHandlers/)
    expect(route).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b/)
  })
})

describe('where a suggestion came from (labels and page)', () => {
  const origin = { runId: 'abcdef123456', startedAt: '2026-11-08T10:00:00Z', status: 'completed', provider: 'openai', model: 'gpt-4o-mini' }
  test('only agent suggestions get a line, and it says run, model and outcome plainly', () => {
    expect(originLabel({ source: 'user', sourceRunId: null, origin: null })).toBeNull()
    expect(originLabel({ source: 'agent', sourceRunId: 'abcdef123456', origin })).toContain('using gpt-4o-mini')
    expect(originLabel({ source: 'agent', sourceRunId: 'abcdef123456', origin })).toContain('(run abcdef12)')
    expect(originLabel({ source: 'agent', sourceRunId: 'abcdef123456', origin: { ...origin, status: 'failed' } })).toContain('which then failed')
  })
  test('a run that cannot be looked up is said so, not invented', () => {
    expect(originLabel({ source: 'agent', sourceRunId: 'abcdef123456', origin: null })).toContain('can no longer look up')
    expect(originLabel({ source: 'agent', sourceRunId: null, origin: null })).toBe('Suggested by an agent run')
  })
  test('the page shows it with a reminder to check against what the person asked', () => {
    const page = read('src/components/settings/agent-memory-page.tsx')
    expect(page).toContain('originLabel(row)')
    expect(page).toContain('Check it against what you actually asked before approving.')
  })
})

describe('pending suggestion badge', () => {
  test('a malformed reply shows no badge instead of breaking the sidebar', () => {
    expect(parsePendingMemoryCount({ count: 3 })).toBe(3)
    expect(parsePendingMemoryCount({ count: 2.9 })).toBe(2)
    for (const bad of [null, undefined, {}, { count: '4' }, { count: -1 }, { count: 0 }, { count: Number.NaN }, 'x']) expect(parsePendingMemoryCount(bad)).toBe(0)
  })
  test('the sidebar asks only for the Agent Memory entry and the page tells the badge when something changes', () => {
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("usePendingMemorySuggestions(item.page === 'agent-memory'")
    expect(sidebar).toContain("item.page === 'agent-memory' ? pendingBadgeLabel(pendingMemory)")
    const page = read('src/components/settings/agent-memory-page.tsx')
    expect(page.match(/MEMORY_PENDING_CHANGED_EVENT\)\)/g)?.length).toBe(2)
  })
})
