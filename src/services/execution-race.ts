/**
 * First-wins races inside a parallel branch wave.
 *
 * A step opts in with `data.raceGroup: "<name>"`. Steps that share a name and
 * start in the same wave run side by side; the first one to finish WITHOUT an
 * error wins and its output continues down the flow. The others are told to
 * stop and are recorded as skipped ("race lost"), exactly like a branch that
 * was not selected, so a downstream merge step simply sees one active input.
 *
 * Safety rules:
 *   - Only steps that read or compute may race. A step that sends, writes or
 *     pays is never eligible, because cancelling cannot undo something that
 *     already happened (the loser may still have finished it).
 *   - A group needs at least two eligible members in the same wave. Otherwise
 *     the setting is ignored and every member runs normally.
 *   - If every member fails, nobody wins and each failure is handled by its
 *     own error setting, as in any wave.
 *   - A step without `raceGroup` is unaffected, so existing workflows behave
 *     exactly as before.
 */

/** Step types that only compute. Always race-safe. */
const RACE_SAFE_TYPES: ReadonlySet<string> = new Set(['code', 'javascript', 'python', 'mapper', 'aggregator', 'convert'])
const SAFE_HTTP_METHODS = ['GET', 'HEAD', 'OPTIONS']

const GROUP_NAME = /^[A-Za-z0-9_-]{1,40}$/

export function readRaceGroup(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const raw = (data as Record<string, unknown>).raceGroup
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  return GROUP_NAME.test(name) ? name : null
}

/** Whether a step may take part in a race (computing steps and read-only HTTP requests). */
export function isRaceEligible(type: unknown, data: unknown): boolean {
  const t = String(type || '')
  if (RACE_SAFE_TYPES.has(t)) return true
  if (t === 'http_request') {
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    return SAFE_HTTP_METHODS.includes(String(d.method || d.httpMethod || 'GET').toUpperCase())
  }
  return false
}

export interface RaceWaveMember { type: string; data: Record<string, unknown> }

/**
 * Which positions of a wave race against each other. Only groups with two or
 * more members that are ALL eligible are returned; anything else is dropped so
 * the whole group runs normally.
 */
export function planRaceGroups(wave: readonly RaceWaveMember[]): Map<string, number[]> {
  const byName = new Map<string, number[]>()
  wave.forEach((member, index) => {
    const name = readRaceGroup(member.data)
    if (!name) return
    byName.set(name, [...(byName.get(name) ?? []), index])
  })
  const groups = new Map<string, number[]>()
  for (const [name, indexes] of byName) {
    if (indexes.length >= 2 && indexes.every(i => isRaceEligible(wave[i].type, wave[i].data))) groups.set(name, indexes)
  }
  return groups
}

export interface RaceRunResult { error?: unknown }

export interface RaceOutcome<T> {
  /** One entry per run, in order. A loser keeps whatever it returned, which must be ignored. */
  results: T[]
  /** Index of the first run that finished without an error, or -1 when all failed. */
  winner: number
}

/**
 * Starts every run at once, each with its own abort signal (also aborted when
 * `parent` is). The first success aborts the others. Waits for all runs to
 * settle so nothing is left running in the background, then reports the winner.
 */
export async function raceFirstSuccess<T extends RaceRunResult>(
  runs: ReadonlyArray<(signal: AbortSignal) => Promise<T>>,
  parent?: AbortSignal,
): Promise<RaceOutcome<T>> {
  const controllers = runs.map(() => new AbortController())
  const onParentAbort = () => controllers.forEach(c => c.abort())
  if (parent?.aborted) onParentAbort()
  else parent?.addEventListener('abort', onParentAbort, { once: true })

  let winner = -1
  try {
    const results = await Promise.all(runs.map(async (run, index) => {
      const result = await run(controllers[index].signal)
      if (winner === -1 && !result.error && !controllers[index].signal.aborted) {
        winner = index
        controllers.forEach((c, i) => { if (i !== index) c.abort() })
      }
      return result
    }))
    return { results, winner }
  } finally {
    parent?.removeEventListener('abort', onParentAbort)
  }
}
