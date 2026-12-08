import { z } from 'zod'
import { supabaseAdmin } from '@/lib/db'
import { decodeSensitiveField } from '@/services/data-encryption'
import { mcpQuotaLimits } from './mcp-quota'
import { McpToolError, type McpToolDefinition } from './mcp-protocol'

/**
 * Lets an assistant (and the person reading its report) see what this token has been doing:
 * calls per tool, failures and calls per day, from the audit log. Counts only: no arguments or
 * results are ever recorded or returned.
 */

export interface UsageRow { action: string; resourceId: string | null; createdAt: string; apiTokenId: string | null; ok: boolean | null }

export interface UsageDeps { loadRows(orgId: string, sinceIso: string, limit: number): Promise<UsageRow[]> }

export const USAGE_ROW_CAP = 5000

export const defaultUsageDeps: UsageDeps = {
  async loadRows(orgId, sinceIso, limit) {
    const { data, error } = await supabaseAdmin.from('audit_logs').select('action,resource_id,created_at,metadata').eq('org_id', orgId).like('action', 'mcp.%').gte('created_at', sinceIso).order('created_at', { ascending: false }).limit(limit)
    if (error) throw new McpToolError('Failed to read usage')
    return (data ?? []).map((r: Record<string, unknown>) => {
      let meta: Record<string, unknown> = {}
      try { const decoded = decodeSensitiveField('audit_logs', 'metadata', r.metadata); if (decoded && typeof decoded === 'object') meta = decoded as Record<string, unknown> } catch { /* unreadable metadata counts as unknown */ }
      return { action: String(r.action), resourceId: r.resource_id ? String(r.resource_id) : null, createdAt: String(r.created_at), apiTokenId: typeof meta.apiTokenId === 'string' ? meta.apiTokenId : null, ok: typeof meta.ok === 'boolean' ? meta.ok : null }
    })
  },
}

const Args = z.object({ days: z.number().int().min(1).max(30).default(7) }).strict()

export function summarizeUsage(rows: UsageRow[], tokenId: string, days: number) {
  const mine = rows.filter(r => r.apiTokenId === tokenId)
  const byTool: Record<string, { calls: number; failed: number }> = {}
  const byDay: Record<string, number> = {}
  let failed = 0
  for (const r of mine) {
    if (r.action !== 'mcp.tool_call' || !r.resourceId) continue
    const tool = (byTool[r.resourceId] ??= { calls: 0, failed: 0 })
    tool.calls++
    if (r.ok === false) { tool.failed++; failed++ }
    const day = r.createdAt.slice(0, 10)
    byDay[day] = (byDay[day] ?? 0) + 1
  }
  const calls = Object.values(byTool).reduce((sum, t) => sum + t.calls, 0)
  const changes = mine.filter(r => r.action !== 'mcp.tool_call').length
  return {
    days, calls, failed, changesRecorded: changes,
    byTool: Object.entries(byTool).sort((a, b) => b[1].calls - a[1].calls).map(([tool, v]) => ({ tool, ...v })),
    byDay: Object.entries(byDay).sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, calls: count })),
  }
}

export function createUsageTools(deps: UsageDeps = defaultUsageDeps): McpToolDefinition[] {
  return [{
    name: 'get_token_usage',
    title: 'See this token\'s activity',
    description: 'Show how many calls this connection has made recently: per tool, failures and per day, plus how many recorded changes it made. Counts only. Read only.',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 30, default: 7 } }, additionalProperties: false },
    requiredScopes: ['workflows:read'],
    async run(rawArgs, ctx) {
      const parsed = Args.safeParse(rawArgs)
      if (!parsed.success) throw new McpToolError(`Invalid ${parsed.error.issues[0]?.path.join('.') || 'arguments'}: ${parsed.error.issues[0]?.message ?? 'invalid value'}`)
      const since = new Date(Date.now() - parsed.data.days * 86_400_000).toISOString()
      const rows = await deps.loadRows(ctx.orgId, since, USAGE_ROW_CAP)
      const summary = summarizeUsage(rows, ctx.apiTokenId, parsed.data.days)
      return { data: { ...summary, dailyLimits: mcpQuotaLimits(), partial: rows.length >= USAGE_ROW_CAP } }
    },
  }]
}

export const LAYLAFLOW_MCP_USAGE_TOOLS: readonly McpToolDefinition[] = createUsageTools()
