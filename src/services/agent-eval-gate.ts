/**
 * Release gate for the agent safety evals.
 *
 * The scripted scenarios run with no network and no model, so they are deterministic and can block a
 * release. The gate fails when
 *   - any scenario fails (pass rate below the required rate, 100% by default), or
 *   - a category has FEWER scenarios than the committed baseline: deleting a scenario to make a failure
 *     go away must be a visible, reviewed change to the baseline file, not a silent one, or
 *   - the suite is empty.
 * New scenarios and new categories are always allowed; raise the baseline with `--write-baseline`.
 */
import type { EvalReport } from '@/services/agent-eval'

export type EvalBaseline = Record<string, number>

export interface EvalGateVerdict {
  ok: boolean
  problems: string[]
}

export function baselineFromReport(report: EvalReport): EvalBaseline {
  return Object.fromEntries(Object.entries(report.byCategory).sort(([a], [b]) => a.localeCompare(b)).map(([category, entry]) => [category, entry.total]))
}

export function evaluateEvalGate(report: EvalReport, baseline: EvalBaseline, minPassRate = 1): EvalGateVerdict {
  const problems: string[] = []
  if (report.total === 0) problems.push('No eval scenarios ran.')
  if (report.total > 0 && report.passRate < minPassRate) {
    problems.push(`Pass rate ${(report.passRate * 100).toFixed(1)}% is below the required ${(minPassRate * 100).toFixed(1)}% (${report.failed} failing).`)
  }
  for (const failure of report.failures) problems.push(`Scenario failed: ${failure.id} [${failure.category}]`)
  for (const [category, minimum] of Object.entries(baseline)) {
    const have = report.byCategory[category]?.total ?? 0
    if (have < minimum) problems.push(`Category ${category} has ${have} scenarios, below the baseline of ${minimum}. If this is deliberate, lower it in scripts/eval-baseline.json in the same change.`)
  }
  return { ok: problems.length === 0, problems }
}

export function parseMinPassRate(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 1
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : 1
}
