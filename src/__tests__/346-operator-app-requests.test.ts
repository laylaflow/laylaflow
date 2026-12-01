import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isPlatformOperator, parseOperatorEmails } from '@/lib/operator'
import { appRequestKey, escapeIlike, groupAppRequests, type AppRequestRow } from '@/services/app-request-insights'

const row = (over: Partial<AppRequestRow>): AppRequestRow => ({ id: crypto.randomUUID(), org_id: 'org-a', query: 'Canva', note: '', status: 'open', created_at: '2026-12-01T10:00:00Z', ...over })

describe('platform operator allowlist', () => {
  it('fails closed when nothing is configured', () => {
    expect(isPlatformOperator('me@example.com', undefined)).toBe(false)
    expect(isPlatformOperator('me@example.com', '')).toBe(false)
    expect(isPlatformOperator('', 'me@example.com')).toBe(false)
    expect(isPlatformOperator(undefined, 'me@example.com')).toBe(false)
  })

  it('matches listed emails without caring about case or spaces, and nobody else', () => {
    const configured = ' Me@Example.com , second@example.com ,not-an-email'
    expect(parseOperatorEmails(configured)).toEqual(['me@example.com', 'second@example.com'])
    expect(isPlatformOperator('ME@example.COM', configured)).toBe(true)
    expect(isPlatformOperator('second@example.com', configured)).toBe(true)
    expect(isPlatformOperator('other@example.com', configured)).toBe(false)
    expect(isPlatformOperator('example.com', configured)).toBe(false)
  })
})

describe('app request grouping', () => {
  it('merges spelling and spacing variants and counts distinct organizations', () => {
    const groups = groupAppRequests([
      row({ query: 'Canva', org_id: 'a' }),
      row({ query: '  canva ', org_id: 'a' }),
      row({ query: 'CANVA', org_id: 'b' }),
      row({ query: 'MongoDB', org_id: 'a' }),
    ])
    expect(groups.map(group => [group.key, group.requests, group.organizations])).toEqual([['canva', 3, 2], ['mongodb', 1, 1]])
  })

  it('orders by demand, then by newest', () => {
    const groups = groupAppRequests([
      row({ query: 'Old', created_at: '2026-11-01T00:00:00Z' }),
      row({ query: 'New', created_at: '2026-12-01T00:00:00Z' }),
      row({ query: 'Busy', created_at: '2026-10-01T00:00:00Z' }),
      row({ query: 'Busy', created_at: '2026-10-02T00:00:00Z' }),
    ])
    expect(groups.map(group => group.name)).toEqual(['Busy', 'New', 'Old'])
  })

  it('stays open while anyone is still asking, otherwise follows the newest status', () => {
    expect(groupAppRequests([row({ status: 'built', created_at: '2026-11-01T00:00:00Z' }), row({ status: 'open', created_at: '2026-12-01T00:00:00Z' })])[0].status).toBe('open')
    expect(groupAppRequests([row({ status: 'built', created_at: '2026-12-01T00:00:00Z' }), row({ status: 'declined', created_at: '2026-11-01T00:00:00Z' })])[0].status).toBe('built')
  })

  it('keeps a few distinct notes, newest first, and skips empty ones', () => {
    const [group] = groupAppRequests([
      row({ note: 'first', created_at: '2026-11-01T00:00:00Z' }),
      row({ note: '', created_at: '2026-11-02T00:00:00Z' }),
      row({ note: 'first', created_at: '2026-11-03T00:00:00Z' }),
      row({ note: 'second', created_at: '2026-11-04T00:00:00Z' }),
    ])
    expect(group.notes).toEqual(['second', 'first'])
  })

  it('ignores blank names and escapes ILIKE wildcards', () => {
    expect(groupAppRequests([row({ query: '   ' })])).toEqual([])
    expect(appRequestKey('  A   b ')).toBe('a b')
    expect(escapeIlike('50%_off\\')).toBe('50\\%\\_off\\\\')
  })
})

describe('operator routes and screen', () => {
  const route = readFileSync('src/app/api/v1/operator/app-requests/route.ts', 'utf8')
  const status = readFileSync('src/app/api/v1/operator/status/route.ts', 'utf8')
  const sidebar = readFileSync('src/components/layout/sidebar.tsx', 'utf8')

  it('answers 404 to anyone who is not a named operator, on read and on change', () => {
    expect(route.match(/if \(!isPlatformOperator\(ctx\.email\)\) return notFound\(\)/g)?.length).toBe(2)
    expect(route).toContain('GET, PATCH')
    expect(status).toContain('isPlatformOperator(ctx.email)')
  })

  it('validates the status and escapes the name before updating', () => {
    expect(route).toContain('APP_REQUEST_STATUSES.includes(status)')
    expect(route).toContain('escapeIlike(name)')
  })

  it('only shows the sidebar link to operators', () => {
    expect(sidebar).toContain('isOperator &&')
    expect(sidebar).toContain("page: 'operator-app-requests'")
  })

  it('has the status migration in the repo', () => {
    const sql = readFileSync('supabase/migrations/0202_app_request_status.sql', 'utf8')
    expect(sql).toContain("check (status in ('open', 'built', 'declined'))")
    expect(sql).toContain('add column if not exists status')
  })
})
