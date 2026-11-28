import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { canManageRow, expiryLabel, groupMemories, scopeLabel, statusLabel, type MemoryRow } from '@/lib/agent-memory-rows'

const NOW = new Date('2026-11-08T12:00:00.000Z')
const row = (over: Partial<MemoryRow>): MemoryRow => ({ id: 'a', scope: { kind: 'org' }, kind: 'fact', content: 'x', source: 'user', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', expiresAt: null, supersedesId: null, ...over })
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('agent memory page helpers', () => {
  test('groups pending, active and history; expired items leave the active and pending lists', () => {
    const rows = [
      row({ id: 'p', status: 'pending', source: 'agent', expiresAt: '2026-12-01T00:00:00.000Z' }),
      row({ id: 'p-old', status: 'pending', source: 'agent', expiresAt: '2026-11-01T00:00:00.000Z' }),
      row({ id: 'a1', createdAt: '2026-11-02T00:00:00.000Z' }),
      row({ id: 'a2', createdAt: '2026-11-03T00:00:00.000Z' }),
      row({ id: 'a-exp', expiresAt: '2026-11-08T11:59:59.000Z' }),
      row({ id: 's', status: 'superseded' }),
      row({ id: 'd', status: 'deleted', content: null }),
    ]
    const g = groupMemories(rows, NOW)
    expect(g.pending.map(r => r.id)).toEqual(['p'])
    expect(g.active.map(r => r.id)).toEqual(['a2', 'a1'])
    expect(g.history.map(r => r.id).sort()).toEqual(['a-exp', 'd', 'p-old', 's'])
  })
  test('labels never imply a deleted memory still has text, and expiry reads plainly', () => {
    expect(statusLabel(row({ status: 'deleted', content: null }), NOW)).toContain('erased')
    expect(statusLabel(row({ status: 'pending' }), NOW)).toBe('Waiting for approval')
    expect(statusLabel(row({ expiresAt: '2020-01-01T00:00:00.000Z' }), NOW)).toBe('Expired')
    expect(expiryLabel({ expiresAt: null }, NOW)).toBe('Kept until deleted')
    expect(expiryLabel({ expiresAt: '2026-11-09T06:00:00.000Z' }, NOW)).toBe('Expires in 1 day')
    expect(expiryLabel({ expiresAt: '2026-11-18T12:00:00.000Z' }, NOW)).toBe('Expires in 10 days')
  })
  test('scope labels do not reveal another user, and manage buttons follow the server rules', () => {
    expect(scopeLabel({ kind: 'user', userId: 'me' }, 'me')).toBe('Only me')
    expect(scopeLabel({ kind: 'user', userId: 'other' }, 'me')).toBe('Private')
    expect(canManageRow({ scope: { kind: 'org' } }, { id: 'me', role: 'member' })).toBe(false)
    expect(canManageRow({ scope: { kind: 'org' } }, { id: 'me', role: 'admin' })).toBe(true)
    expect(canManageRow({ scope: { kind: 'user', userId: 'me' } }, { id: 'me', role: 'member' })).toBe(true)
    expect(canManageRow({ scope: { kind: 'user', userId: 'x' } }, { id: 'me', role: 'owner' })).toBe(false)
    expect(canManageRow({ scope: { kind: 'org' } }, null)).toBe(false)
  })
})

describe('agent memory page wiring', () => {
  const page = read('src/components/settings/agent-memory-page.tsx')
  test('is reachable from the shell, the sidebar and the page type, for every member', () => {
    expect(read('src/lib/types.ts')).toContain("'agent-memory'")
    expect(read('src/components/layout/app-shell.tsx')).toContain("case 'agent-memory'")
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("page: 'agent-memory'")
    expect(sidebar.match(/item\.page === 'ai-governance'\)[^\n]*role !== 'owner'/)?.[0] ?? '').not.toContain('agent-memory')
  })
  test('uses only the memory and settings routes, with the real actions', () => {
    for (const call of ["'/api/v1/ai/memory'", "'/api/v1/ai/agent-settings'", "action: 'approve'", "action: 'correct'", 'api.delete(']) expect(page).toContain(call)
    expect(page).toContain('disabled={!isAdmin')
    expect(page).toContain('window.confirm(')
    expect(page).not.toContain('dangerouslySetInnerHTML')
  })
  test('offers organization scope only to admins and never sends a user id or source', () => {
    expect(page).toContain("{isAdmin && <option value=\"org\">")
    expect(page).toContain("scope === 'project' ? { kind: 'project', projectId } : { kind: scope }")
    expect(page).not.toMatch(/source:\s*['"]/)
    expect(page).not.toContain('userId:')
  })
})
