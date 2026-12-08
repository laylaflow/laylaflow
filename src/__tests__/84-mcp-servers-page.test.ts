import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_MCP_PICKER_MAX, countAgentReadyTools, mergeToolRows, previewArguments, suggestServerKey } from '@/lib/mcp-tool-rows'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('MCP servers settings helpers', () => {
  test('discovered tools start disabled and not read-only, whatever the server claims', () => {
    const rows = mergeToolRows([{ name: 'b', title: null, description: 'd', readOnlyHint: true }, { name: 'a', title: 'A', description: '', readOnlyHint: false }], [])
    expect(rows.map((r) => r.name)).toEqual(['a', 'b'])
    expect(rows.every((r) => !r.enabled && !r.readOnly && r.discovered)).toBe(true)
    expect(rows[1].serverClaimsReadOnly).toBe(true)
    expect(rows[1].readOnly).toBe(false)
  })

  test('the admin grant wins and grants for vanished tools stay visible', () => {
    const rows = mergeToolRows(
      [{ name: 'search', title: null, description: '', readOnlyHint: false }],
      [{ tool_name: 'search', enabled: true, read_only: true }, { tool_name: 'gone', enabled: true, read_only: false }],
    )
    expect(rows.find((r) => r.name === 'search')).toMatchObject({ enabled: true, readOnly: true, serverClaimsReadOnly: false })
    expect(rows.find((r) => r.name === 'gone')).toMatchObject({ enabled: true, discovered: false })
  })

  test('server key suggestions and argument previews', () => {
    expect(suggestServerKey('Company Knowledge Base!')).toBe('company-knowledge-base')
    expect(suggestServerKey('  ')).toBe('')
    expect(suggestServerKey('x')).toBe('')
    expect(suggestServerKey('a'.repeat(200)).length).toBe(80)
    expect(previewArguments({ a: 1 })).toEqual({ text: '{\n  "a": 1\n}', truncated: false })
    const big = previewArguments({ t: 'x'.repeat(5000) }, 100)
    expect(big.truncated).toBe(true)
    expect(big.text.length).toBe(100)
    const circular: Record<string, unknown> = {}; circular.self = circular
    expect(previewArguments(circular).text).toBe('[unreadable arguments]')
  })
})

describe('MCP servers page wiring and safety', () => {
  const page = read('src/components/settings/mcp-servers-page.tsx')

  test('remote text is rendered as plain text and secrets are never read back', () => {
    expect(page).not.toContain('dangerouslySetInnerHTML')
    expect(page).not.toContain('innerHTML')
    expect(page).not.toContain('encrypted_auth')
    expect(page).toContain('type="password"')
    expect(page).toContain('autoComplete="off"')
  })

  test('a disabled grant is always saved as not read-only, and only owners and admins see the page', () => {
    expect(page).toContain('readOnly: enabled ? readOnly : false')
    expect(page).toContain("user?.role === 'owner' || user?.role === 'admin'")
    expect(page).toContain('if (!isAdmin) return')
    // Navigation lives in the Canvas sidebar: the MCP item is marked privileged, and privileged items are
    // filtered out for anyone who is not an owner or admin.
    const sidebar = read('src/components/canvas/canvas-sidebar.tsx')
    expect(sidebar).toMatch(/\{ page: 'mcp-servers',[^}]*privileged: true/)
    expect(sidebar).toContain("user?.role === 'owner' || user?.role === 'admin'")
    expect(sidebar).toContain('!item.privileged || isPrivileged')
  })

  test('the page is registered as a route', () => {
    expect(read('src/lib/types.ts')).toContain("'mcp-servers'")
    const shell = read('src/components/layout/app-shell.tsx')
    expect(shell).toContain("case 'mcp-servers': return <McpServersPage />")
    expect(shell).toContain("import('@/components/settings/mcp-servers-page')")
  })

  test('the page only uses endpoints that exist', () => {
    const used = [...page.matchAll(/\$\{base\}(\/[a-z-]+)|'(\/api\/v1\/mcp-servers[^'`]*)'|`(\/api\/v1\/mcp-servers[^`]*)`/g)]
    expect(used.length).toBeGreaterThan(5)
    for (const suffix of ['/tool-grants', '/tools', '/requests']) expect(page).toContain(suffix)
    for (const routeFile of [
      'src/app/api/v1/mcp-servers/route.ts', 'src/app/api/v1/mcp-servers/[id]/route.ts',
      'src/app/api/v1/mcp-servers/[id]/tool-grants/route.ts', 'src/app/api/v1/mcp-servers/[id]/tools/route.ts',
      'src/app/api/v1/mcp-servers/[id]/requests/route.ts', 'src/app/api/v1/mcp-servers/[id]/requests/[requestId]/route.ts',
    ]) expect(() => read(routeFile)).not.toThrow()
  })
})

describe('agent playground MCP picker', () => {
  test('a server is usable only for tools enabled by an admin AND marked read-only', () => {
    expect(countAgentReadyTools([])).toBe(0)
    expect(countAgentReadyTools([
      { tool_name: 'a', enabled: true, read_only: true },
      { tool_name: 'b', enabled: true, read_only: false },
      { tool_name: 'c', enabled: false, read_only: true },
      { tool_name: 'd', enabled: true, read_only: true },
    ])).toBe(2)
    expect(AGENT_MCP_PICKER_MAX).toBe(5)
  })

  test('data-changing tools count only when an admin opted in to agent proposals', () => {
    expect(countAgentReadyTools([
      { tool_name: 'w1', enabled: true, read_only: false, agent_may_propose: true },
      { tool_name: 'w2', enabled: true, read_only: false },
      { tool_name: 'w3', enabled: true, read_only: false, agent_may_propose: false },
      { tool_name: 'w4', enabled: false, read_only: false, agent_may_propose: true },
    ])).toBe(1)
    const rows = mergeToolRows([], [
      { tool_name: 'on', enabled: true, read_only: false, agent_may_propose: true },
      { tool_name: 'off', enabled: false, read_only: false, agent_may_propose: true },
      { tool_name: 'ro', enabled: true, read_only: true, agent_may_propose: true },
    ])
    expect(Object.fromEntries(rows.map((r) => [r.name, r.agentMayPropose]))).toEqual({ off: false, on: true, ro: false })
  })

  test('the settings page has the opt-in switch and labels agent proposals for reviewers', () => {
    const page = read('src/components/settings/mcp-servers-page.tsx')
    expect(page).toContain('Let AI agents propose it (a person still approves)')
    expect(page).toContain('Proposed by AI agent')
    expect(page).toContain('agentMayPropose: enabled && !readOnly && agentMayPropose')
  })

  test('the picker is admin-only, capped, and only sends selected servers', () => {
    const page = read('src/components/agents/agent-playground-page.tsx')
    expect(page).toContain("const isAdmin = user?.role === 'owner' || user?.role === 'admin'")
    expect(page).toContain('{isAdmin && <Card>')
    expect(page).toContain('...(mcpServerIds.length > 0 ? { mcpServerIds } : {})')
    expect(page).toContain('disabled={!usable ||')
    expect(page).toContain('current.length >= AGENT_MCP_PICKER_MAX ? current')
    expect(page).not.toContain('dangerouslySetInnerHTML')
    // the limit shown in the UI matches the API limit
    const service = read('src/services/agent-mcp-tools.ts')
    expect(service).toContain('AGENT_MCP_MAX_SERVERS = 5')
  })
})
