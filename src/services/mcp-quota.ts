/**
 * Daily limits for one assistant connection (API token), on top of the per-minute rate limit.
 * Two budgets: every tool call, and a smaller one for "heavy" tools that run things or touch
 * GitHub. A runaway agent loop stops here instead of running up your organization's usage.
 * Set MCP_DAILY_CALLS and MCP_DAILY_HEAVY_CALLS to change them.
 */

export const HEAVY_MCP_TOOLS: ReadonlySet<string> = new Set(['test_workflow', 'test_node', 'run_workflow', 'retry_execution', 'export_to_git', 'import_from_git', 'preview_git_import'])

export const DEFAULT_DAILY_CALLS = 5000
export const DEFAULT_DAILY_HEAVY_CALLS = 300
const DAY_MS = 86_400_000

export interface McpQuotaLimits { dailyCalls: number; dailyHeavyCalls: number }

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback
}

export function mcpQuotaLimits(env: Record<string, string | undefined> = process.env): McpQuotaLimits {
  return { dailyCalls: positive(env.MCP_DAILY_CALLS, DEFAULT_DAILY_CALLS), dailyHeavyCalls: positive(env.MCP_DAILY_HEAVY_CALLS, DEFAULT_DAILY_HEAVY_CALLS) }
}

export interface QuotaCheck { (key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; resetAt: number }> }

function hoursText(resetAt: number, now: number): string {
  const hours = Math.max(1, Math.ceil((resetAt - now) / 3_600_000))
  return hours === 1 ? 'about an hour' : `about ${hours} hours`
}

/** Returns null when the call may go ahead, or the plain refusal to show the assistant. */
export async function checkMcpDailyQuota(tokenId: string, tool: string, check: QuotaCheck, limits: McpQuotaLimits = mcpQuotaLimits(), now: number = Date.now()): Promise<string | null> {
  const all = await check(`mcp-day:${tokenId}`, limits.dailyCalls, DAY_MS)
  if (!all.allowed) return `This connection reached its daily limit of ${limits.dailyCalls} calls. It resets in ${hoursText(all.resetAt, now)}. Stop retrying and tell the person.`
  if (HEAVY_MCP_TOOLS.has(tool)) {
    const heavy = await check(`mcp-day-heavy:${tokenId}`, limits.dailyHeavyCalls, DAY_MS)
    if (!heavy.allowed) return `This connection reached its daily limit of ${limits.dailyHeavyCalls} test, run and GitHub calls. It resets in ${hoursText(heavy.resetAt, now)}. Stop retrying and tell the person.`
  }
  return null
}
