/**
 * Pure helpers for the MCP servers settings page.
 * Remote tool text is untrusted; these helpers never interpret it, they only merge and order.
 */

export interface DiscoveredTool {
  name: string
  title: string | null
  description: string
  readOnlyHint: boolean
}

export interface ToolGrant {
  tool_name: string
  enabled: boolean
  read_only: boolean
  /** Admin opt-in for agents to queue (not run) this data-changing tool. */
  agent_may_propose?: boolean
}

export interface ToolRow {
  name: string
  title: string | null
  description: string
  /** What the remote server CLAIMS. Informational only; never used to enable anything. */
  serverClaimsReadOnly: boolean
  enabled: boolean
  /** The admin's own classification. */
  readOnly: boolean
  agentMayPropose: boolean
  /** False when a grant exists for a tool the server no longer lists. */
  discovered: boolean
}

/** Every discovered tool starts disabled and not read-only (default deny). Grants win. */
export function mergeToolRows(discovered: readonly DiscoveredTool[], grants: readonly ToolGrant[]): ToolRow[] {
  const byName = new Map<string, ToolRow>()
  for (const tool of discovered) {
    byName.set(tool.name, {
      name: tool.name, title: tool.title, description: tool.description,
      serverClaimsReadOnly: tool.readOnlyHint, enabled: false, readOnly: false, agentMayPropose: false, discovered: true,
    })
  }
  for (const grant of grants) {
    const existing = byName.get(grant.tool_name)
    if (existing) {
      existing.enabled = grant.enabled
      existing.readOnly = grant.read_only
      existing.agentMayPropose = grant.enabled && !grant.read_only && grant.agent_may_propose === true
    } else {
      byName.set(grant.tool_name, {
        name: grant.tool_name, title: null, description: '', serverClaimsReadOnly: false,
        enabled: grant.enabled, readOnly: grant.read_only, agentMayPropose: grant.enabled && !grant.read_only && grant.agent_may_propose === true, discovered: false,
      })
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Suggest a registry key from a display name. The server still validates it. */
export function suggestServerKey(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return slug.length >= 2 ? slug : ''
}

/** Short, safe preview of request arguments for a reviewer. Full JSON is still shown on demand. */
export function previewArguments(args: unknown, max = 2000): { text: string; truncated: boolean } {
  let text: string
  try { text = JSON.stringify(args, null, 2) ?? '{}' } catch { text = '[unreadable arguments]' }
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false }
}

/** How many tools a server offers to AI agents: enabled by an admin and either read-only (run) or opted in for proposals (queued for review). */
export function countAgentReadyTools(grants: readonly ToolGrant[]): number {
  return grants.filter((grant) => grant.enabled && (grant.read_only || grant.agent_may_propose === true)).length
}

/** Agents can use at most this many MCP servers per run (the API enforces the same limit). */
export const AGENT_MCP_PICKER_MAX = 5

export interface PendingMcpRequestItem {
  id: string
  serverId: string
  serverName: string
  toolName: string
  proposedByAgent: boolean
  /** The signed-in person queued this (or ran the agent that did). They cannot approve it unless they are the only reviewer. */
  requestedByYou: boolean
  createdAt: string
  expiresAt: string
}

export interface PendingMcpRequests { count: number; items: PendingMcpRequestItem[]; /** null when it was not needed. */ soleReviewer: boolean | null }

/** Sidebar badge text for the waiting-request count: nothing at 0, capped so it never overflows. */
export function pendingBadgeLabel(count: unknown): string | undefined {
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) return undefined
  return count > 99 ? '99+' : String(Math.floor(count))
}

/** Defensive parse of the API reply: a malformed reply shows no badge instead of breaking the page. */
export function parsePendingMcpRequests(data: unknown): PendingMcpRequests {
  const raw = (data && typeof data === 'object' ? data : {}) as { count?: unknown; items?: unknown; soleReviewer?: unknown }
  const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((item): PendingMcpRequestItem[] => {
    const row = item as Partial<PendingMcpRequestItem> | null
    if (!row || typeof row.id !== 'string' || typeof row.serverId !== 'string' || typeof row.toolName !== 'string') return []
    return [{
      id: row.id, serverId: row.serverId, serverName: typeof row.serverName === 'string' ? row.serverName : 'MCP server',
      toolName: row.toolName, proposedByAgent: row.proposedByAgent === true, requestedByYou: row.requestedByYou === true,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '', expiresAt: typeof row.expiresAt === 'string' ? row.expiresAt : '',
    }]
  })
  const count = typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count >= 0 ? Math.floor(raw.count) : items.length
  return { count, items, soleReviewer: typeof raw.soleReviewer === 'boolean' ? raw.soleReviewer : null }
}
