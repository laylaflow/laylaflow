/**
 * Per-organization budget of code-execution time.
 *
 * The JavaScript sandbox runs synchronously inside the server process, so one organization running
 * many slow or looping code nodes can hold up everyone else. This gives each organization a fair
 * share: at most `budgetMs` of sandbox wall time in any rolling `windowMs` (default 20 s per minute,
 * which is about six runs that hit the 3 s deadline). Past that, further runs are refused with a
 * retryable error until older runs age out of the window.
 *
 * In-memory and per process. With more than one instance each instance enforces its own share, so the
 * effective cap is budget x instances; that is acceptable for protecting a single event loop, which is
 * what this is for. Set LAYLAFLOW_SANDBOX_MS_PER_MINUTE=0 to switch it off.
 */

const DEFAULT_BUDGET_MS = 20_000
const WINDOW_MS = 60_000
const MAX_ORGS_TRACKED = 5_000

interface Entry { at: number; ms: number }

export interface SandboxBudgetConfig { budgetMs: number; windowMs: number }

export function sandboxBudgetConfig(env: Record<string, string | undefined> = process.env): SandboxBudgetConfig {
  const raw = env.LAYLAFLOW_SANDBOX_MS_PER_MINUTE
  if (raw === undefined || raw.trim() === '') return { budgetMs: DEFAULT_BUDGET_MS, windowMs: WINDOW_MS }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return { budgetMs: DEFAULT_BUDGET_MS, windowMs: WINDOW_MS }
  return { budgetMs: Math.floor(parsed), windowMs: WINDOW_MS }
}

export class SandboxBudget {
  private readonly usage = new Map<string, Entry[]>()
  constructor(private readonly config: SandboxBudgetConfig, private readonly now: () => number = Date.now) {}

  private prune(orgId: string): Entry[] {
    const cutoff = this.now() - this.config.windowMs
    const live = (this.usage.get(orgId) ?? []).filter((e) => e.at > cutoff)
    if (live.length === 0) this.usage.delete(orgId)
    else this.usage.set(orgId, live)
    return live
  }

  /** Milliseconds the org has used in the current window. */
  used(orgId: string): number {
    return this.prune(orgId).reduce((sum, e) => sum + e.ms, 0)
  }

  /** Whether a new run may start, and if not, roughly how long until budget frees up. */
  check(orgId: string): { allowed: true } | { allowed: false; retryAfterMs: number; usedMs: number } {
    if (this.config.budgetMs <= 0) return { allowed: true }
    const live = this.prune(orgId)
    const usedMs = live.reduce((sum, e) => sum + e.ms, 0)
    if (usedMs < this.config.budgetMs) return { allowed: true }
    // Oldest entries age out first; wait until enough of them have, to drop back under budget.
    let remaining = usedMs
    let retryAfterMs = this.config.windowMs
    for (const e of live) {
      remaining -= e.ms
      if (remaining < this.config.budgetMs) { retryAfterMs = Math.max(1, e.at + this.config.windowMs - this.now()); break }
    }
    return { allowed: false, retryAfterMs, usedMs }
  }

  /** Record time actually spent by a finished run. */
  record(orgId: string, ms: number): void {
    if (this.config.budgetMs <= 0 || !(ms > 0)) return
    if (!this.usage.has(orgId) && this.usage.size >= MAX_ORGS_TRACKED) {
      // Bound memory: drop the org whose newest entry is oldest.
      let oldest: string | null = null
      let oldestAt = Infinity
      for (const [id, entries] of this.usage) {
        const newest = entries[entries.length - 1]?.at ?? 0
        if (newest < oldestAt) { oldestAt = newest; oldest = id }
      }
      if (oldest) this.usage.delete(oldest)
    }
    const live = this.prune(orgId)
    live.push({ at: this.now(), ms })
    this.usage.set(orgId, live)
  }

  reset(): void { this.usage.clear() }
}

let shared: SandboxBudget | null = null
export function sharedSandboxBudget(): SandboxBudget {
  if (!shared) shared = new SandboxBudget(sandboxBudgetConfig())
  return shared
}
export function resetSharedSandboxBudgetForTests(): void { shared = null }

export const SANDBOX_BUSY_CODE = 'SANDBOX_BUSY'

export function sandboxBusyMessage(retryAfterMs: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
  return `Your organization has used its share of code-execution time for now. This step can run again in about ${seconds} second${seconds === 1 ? '' : 's'}.`
}
