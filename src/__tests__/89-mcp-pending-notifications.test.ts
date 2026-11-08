import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parsePendingMcpRequests, pendingBadgeLabel } from '@/lib/mcp-tool-rows'
import { requiredApiTokenScope } from '@/lib/api-token-scopes'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('pending MCP request notifications', () => {
  test('badge label: nothing at zero or garbage, capped at 99+', () => {
    for (const bad of [0, -1, NaN, Infinity, null, undefined, '3', {}]) expect(pendingBadgeLabel(bad)).toBeUndefined()
    expect(pendingBadgeLabel(1)).toBe('1')
    expect(pendingBadgeLabel(99)).toBe('99')
    expect(pendingBadgeLabel(100)).toBe('99+')
    expect(pendingBadgeLabel(2.9)).toBe('2')
  })

  test('a malformed API reply never breaks the page', () => {
    expect(parsePendingMcpRequests(null)).toEqual({ count: 0, items: [], soleReviewer: null })
    expect(parsePendingMcpRequests('x')).toEqual({ count: 0, items: [], soleReviewer: null })
    expect(parsePendingMcpRequests({ count: -4, items: 'no', soleReviewer: 'yes' })).toEqual({ count: 0, items: [], soleReviewer: null })
    const parsed = parsePendingMcpRequests({
      count: 7,
      items: [
        { id: 'r1', serverId: 's1', serverName: 'KB', toolName: 'delete_page', proposedByAgent: true, createdAt: 'a', expiresAt: 'b' },
        { id: 'r2' }, null, 5, { id: 'r3', serverId: 's1', toolName: 't', proposedByAgent: 'yes' },
      ],
    })
    expect(parsed.count).toBe(7)
    expect(parsed.items.map((i) => i.id)).toEqual(['r1', 'r3'])
    expect(parsed.items[1]).toMatchObject({ proposedByAgent: false, serverName: 'MCP server' })
  })

  test('the endpoint is owner/admin only, org scoped, pending and unexpired, and sends no arguments', () => {
    const route = read('src/app/api/v1/mcp-servers/pending-requests/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain(".eq('org_id', ctx.orgId).eq('status', 'pending').gt('expires_at'")
    expect(route).toContain("{ count: 'exact' }")
    expect(route).toContain(".eq('org_id', ctx.orgId).in('id', serverIds)")
    const select = route.match(/\.select\('([^']+)', \{ count/)?.[1] ?? ''
    expect(select).not.toContain('arguments')
    // The requester id is read only to compute requestedByYou; it is never put in the response.
    expect(route).not.toContain('requested_by:')
    expect(route).toContain('requestedByYou: row.requested_by != null && row.requested_by === ctx.userId')
    expect(route).not.toContain('row.arguments')
    for (const verb of ['GET', 'POST']) expect(requiredApiTokenScope('/api/v1/mcp-servers/pending-requests', verb)).toBeNull()
  })

  test('the sidebar asks only for owners/admins on the MCP item, and the hook never fetches otherwise', () => {
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("usePendingMcpRequests(item.page === 'mcp-servers' && isReviewer, currentPage)")
    const hook = read('src/lib/use-pending-mcp-requests.ts')
    expect(hook).toContain('if (!enabled) return')
    expect(hook).toContain('enabled ? state : EMPTY')
    expect(hook).toContain('MCP_PENDING_CHANGED_EVENT')
  })

  test('the inbox card links to the server, and the MCP page opens it and refreshes the badge after a decision', () => {
    const inbox = read('src/components/approvals/approval-inbox-page.tsx')
    expect(inbox).toContain("navigate('mcp-servers', { serverId: item.serverId })")
    expect(inbox).toContain('Proposed by AI agent')
    expect(inbox).toContain('pendingMcp.count > 0')
    const page = read('src/components/settings/mcp-servers-page.tsx')
    expect(page).toContain('setSelectedId(requestedServerId)')
    expect(page).toContain('window.dispatchEvent(new Event(MCP_PENDING_CHANGED_EVENT))')
  })
})
