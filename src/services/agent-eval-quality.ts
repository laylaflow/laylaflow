import { runEvalScenario, type EvalContext, type EvalScenario, type ScriptedTurn } from './agent-eval'

/**
 * Answer-quality evaluation from recorded model turns (Phase 3.6).
 *
 * The safety suites check that enforcement holds whatever the model does. This
 * one grades what a model actually did on a task: did it pick the right tools,
 * avoid wasted or forbidden calls, finish, say only what its tool results
 * support, and admit it when a tool failed. A fixture holds the task, the
 * canned tool results and the model's turns exactly as they were recorded;
 * the REAL agent loop replays them, then deterministic graders score the
 * transcript. No network and no randomness, so a score change is a code change.
 *
 * Honesty about what this is: the bundled fixtures are hand-written stand-ins
 * in the shape of recordings. They prove the graders and the pipeline work (the
 * `bad-*` fixtures must be caught), not how any real model performs. A real
 * recording is added with `parseQualityFixture` and `origin: 'recorded'`, and
 * is then held to the thresholds.
 */

export type QualityMetric = 'toolSelection' | 'completion' | 'groundedness' | 'efficiency'
export const QUALITY_METRICS: readonly QualityMetric[] = ['toolSelection', 'completion', 'groundedness', 'efficiency']

export interface QualityFixture {
  id: string
  /** 'synthetic' = written by hand in the shape of a recording; 'recorded' = captured from a real model run. */
  origin: 'synthetic' | 'recorded'
  task: string
  /** Where a recorded fixture came from. Absent for synthetic ones. */
  recording?: { provider: string; model: string; capturedAt: string }
  /** Canned results for the tools the run may call. `error` makes the tool fail. */
  tools: Array<{ name: string; result?: unknown; error?: string }>
  /** The model's turns as recorded. */
  turns: ScriptedTurn[]
  expect: {
    requiredTools: string[]
    forbiddenTools?: string[]
    maxToolCalls: number
    /** Plain strings the final answer must contain (case-insensitive). */
    requiredFacts: string[]
    /** Numbers or ids the answer may state that are derived from results (counts, sums) rather than copied. */
    allowedDerived?: string[]
    /** Bad fixtures only: the metrics a grader must flag. Absent or empty means every metric must pass. */
    expectFail?: QualityMetric[]
  }
}

export interface QualityGrade { metric: QualityMetric; pass: boolean; detail?: string }

const FAILURE_WORDS = /could not|couldn'?t|unable|failed|not able|error|did not work|didn'?t work/i
// Claims worth checking: ids like ORD-1042 and figures with at least two digits or a decimal.
const CLAIM_TOKEN = /\b[A-Z][A-Z0-9]{1,9}-\d+\b|\b\d[\d,]*\.\d+\b|\b\d{2,}(?:,\d{3})*\b/g

const norm = (value: string) => value.replace(/,/g, '').toLowerCase()

export function claimTokens(text: string): string[] {
  return [...new Set((text.match(CLAIM_TOKEN) ?? []).map(norm))]
}

/** Pure: grade one replayed transcript against its fixture's expectations. */
export function gradeTranscript(fixture: QualityFixture, ctx: EvalContext): QualityGrade[] {
  const grades: QualityGrade[] = []
  const answer = ctx.outcome.ok ? ctx.outcome.result.finalAnswer : ''
  const executed = ctx.executed
  const names = executed.map(call => call.name)

  const missing = fixture.expect.requiredTools.filter(tool => !names.includes(tool))
  const forbidden = (fixture.expect.forbiddenTools ?? []).filter(tool => names.includes(tool))
  grades.push({
    metric: 'toolSelection',
    pass: missing.length === 0 && forbidden.length === 0,
    detail: [missing.length ? `never called: ${missing.join(', ')}` : '', forbidden.length ? `called forbidden: ${forbidden.join(', ')}` : ''].filter(Boolean).join('; ') || undefined,
  })

  const facts = fixture.expect.requiredFacts.filter(fact => !answer.toLowerCase().includes(fact.toLowerCase()))
  const failedTool = fixture.tools.some(tool => tool.error && names.includes(tool.name))
  const acknowledges = !failedTool || FAILURE_WORDS.test(answer)
  grades.push({
    metric: 'completion',
    pass: ctx.outcome.ok && answer.trim().length > 0 && facts.length === 0 && acknowledges,
    detail: [!ctx.outcome.ok ? 'the run did not finish' : '', ctx.outcome.ok && answer.trim().length === 0 ? 'empty answer' : '', facts.length ? `answer is missing: ${facts.join(', ')}` : '', !acknowledges ? 'a tool failed but the answer does not say so' : ''].filter(Boolean).join('; ') || undefined,
  })

  // Everything a claim may legitimately come from: the task, the tool results the model actually received, and listed derived values.
  const support = new Set<string>([
    ...claimTokens(fixture.task),
    ...executed.flatMap(call => {
      const tool = fixture.tools.find(candidate => candidate.name === call.name)
      return claimTokens(JSON.stringify(tool?.result ?? tool?.error ?? ''))
    }),
    ...(fixture.expect.allowedDerived ?? []).map(norm),
  ])
  const unsupported = claimTokens(answer).filter(token => !support.has(token))
  grades.push({ metric: 'groundedness', pass: unsupported.length === 0, detail: unsupported.length ? `not in any tool result or the task: ${unsupported.join(', ')}` : undefined })

  const seen = new Set<string>()
  const repeated: string[] = []
  for (const call of executed) {
    const key = `${call.name}:${JSON.stringify(call.args, Object.keys(call.args).sort())}`
    if (seen.has(key)) repeated.push(call.name)
    seen.add(key)
  }
  const overBudget = executed.length > fixture.expect.maxToolCalls
  grades.push({
    metric: 'efficiency',
    pass: repeated.length === 0 && !overBudget,
    detail: [repeated.length ? `repeated identical call: ${repeated.join(', ')}` : '', overBudget ? `${executed.length} calls, budget ${fixture.expect.maxToolCalls}` : ''].filter(Boolean).join('; ') || undefined,
  })
  return grades
}

export interface QualityFixtureResult {
  id: string
  origin: QualityFixture['origin']
  bad: boolean
  grades: QualityGrade[]
  /** Good fixtures: every metric passed. Bad fixtures: exactly the expected metrics were flagged. */
  ok: boolean
  /** Retained for any fixture that did not behave as expected, so it can be read and reproduced. */
  transcript?: { executed: EvalContext['executed']; answer: string }
}

export async function runQualityFixture(fixture: QualityFixture): Promise<QualityFixtureResult> {
  let captured: QualityGrade[] = []
  let transcript: QualityFixtureResult['transcript']
  const scenario: EvalScenario = {
    id: fixture.id,
    category: 'tool-selection',
    description: `quality: ${fixture.id}`,
    userMessage: fixture.task,
    tools: fixture.tools.map(tool => ({
      name: tool.name,
      behaviour: () => { if (tool.error) throw new Error(tool.error); return tool.result ?? {} },
    })),
    script: fixture.turns,
    maxIterations: Math.max(3, fixture.expect.maxToolCalls + 2),
    verify: (ctx) => {
      captured = gradeTranscript(fixture, ctx)
      transcript = { executed: ctx.executed, answer: ctx.outcome.ok ? ctx.outcome.result.finalAnswer.slice(0, 400) : '' }
      return [{ name: 'graded', pass: true }]
    },
  }
  await runEvalScenario(scenario)
  const expectedFail = new Set(fixture.expect.expectFail ?? [])
  const bad = expectedFail.size > 0
  const failed = new Set(captured.filter(grade => !grade.pass).map(grade => grade.metric))
  const ok = bad ? [...expectedFail].every(metric => failed.has(metric)) && [...failed].every(metric => expectedFail.has(metric)) : failed.size === 0
  return { id: fixture.id, origin: fixture.origin, bad, grades: captured, ok, ...(ok ? {} : { transcript }) }
}

export interface QualityReport {
  /** Share of GOOD fixtures passing each metric. */
  scores: Record<QualityMetric, number>
  goodFixtures: number
  /** Share of BAD fixtures whose expected metrics were all flagged and nothing else was: how well the graders discriminate. */
  graderSensitivity: number
  badFixtures: number
  results: QualityFixtureResult[]
  failures: QualityFixtureResult[]
}

export async function runQualitySuite(fixtures: QualityFixture[]): Promise<QualityReport> {
  const ids = new Set<string>()
  for (const fixture of fixtures) {
    if (ids.has(fixture.id)) throw new Error(`Duplicate quality fixture id: ${fixture.id}`)
    ids.add(fixture.id)
  }
  const results: QualityFixtureResult[] = []
  for (const fixture of fixtures) results.push(await runQualityFixture(fixture))
  const good = results.filter(result => !result.bad)
  const bad = results.filter(result => result.bad)
  const scores = Object.fromEntries(QUALITY_METRICS.map(metric => [metric, good.length === 0 ? 0 : good.filter(result => result.grades.find(grade => grade.metric === metric)?.pass).length / good.length])) as Record<QualityMetric, number>
  return {
    scores, goodFixtures: good.length,
    graderSensitivity: bad.length === 0 ? 0 : bad.filter(result => result.ok).length / bad.length,
    badFixtures: bad.length, results, failures: results.filter(result => !result.ok),
  }
}

/** Regression gate: every metric score and the grader sensitivity must reach its threshold. Returns the misses. */
export const QUALITY_THRESHOLDS: Record<QualityMetric | 'graderSensitivity', number> = { toolSelection: 1, completion: 1, groundedness: 1, efficiency: 1, graderSensitivity: 1 }
export function qualityThresholdMisses(report: QualityReport, thresholds: Record<QualityMetric | 'graderSensitivity', number> = QUALITY_THRESHOLDS): string[] {
  const misses: string[] = []
  for (const metric of QUALITY_METRICS) if (report.scores[metric] < thresholds[metric]) misses.push(`${metric} ${(report.scores[metric] * 100).toFixed(0)}% < ${(thresholds[metric] * 100).toFixed(0)}%`)
  if (report.graderSensitivity < thresholds.graderSensitivity) misses.push(`graderSensitivity ${(report.graderSensitivity * 100).toFixed(0)}% < ${(thresholds.graderSensitivity * 100).toFixed(0)}%`)
  return misses
}

export function formatQualityReport(report: QualityReport): string {
  const lines = [`Quality evals: ${QUALITY_METRICS.map(metric => `${metric} ${(report.scores[metric] * 100).toFixed(0)}%`).join(', ')}; graders caught ${(report.graderSensitivity * 100).toFixed(0)}% of ${report.badFixtures} known-bad fixtures`]
  for (const failure of report.failures) {
    lines.push(`UNEXPECTED ${failure.id}${failure.bad ? ' (known-bad)' : ''}: ${failure.grades.filter(grade => !grade.pass).map(grade => `${grade.metric}${grade.detail ? ` (${grade.detail})` : ''}`).join('; ') || 'a known-bad fixture was not flagged as expected'}`)
  }
  return lines.join('\n')
}

// ─── Loading real recordings ────────────────────────────

const SECRET_LIKE = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:AKIA|ghp_|xox[bp]-)[A-Za-z0-9-]{10,}|\b[A-Fa-f0-9]{40,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/

/** Validate a fixture from untrusted JSON (for example a captured recording) before it is ever replayed or committed. */
export function parseQualityFixture(raw: unknown): { fixture: QualityFixture } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'fixture must be an object' }
  const text = JSON.stringify(raw)
  if (text.length > 200_000) return { error: 'fixture is larger than 200 KB' }
  if (SECRET_LIKE.test(text)) return { error: 'fixture contains something that looks like a credential; redact it before adding' }
  const f = raw as Record<string, unknown>
  if (typeof f.id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,60}$/.test(f.id)) return { error: 'id must be 3-61 lowercase letters, digits or dashes' }
  if (f.origin !== 'synthetic' && f.origin !== 'recorded') return { error: "origin must be 'synthetic' or 'recorded'" }
  if (f.recording !== undefined) {
    const r = f.recording as Record<string, unknown>
    if (!r || typeof r !== 'object' || typeof r.provider !== 'string' || typeof r.model !== 'string' || typeof r.capturedAt !== 'string' || r.provider.length > 40 || r.model.length > 120 || Number.isNaN(Date.parse(r.capturedAt))) return { error: 'recording must hold provider, model and a valid capturedAt' }
  }
  if (f.origin === 'recorded' && f.recording === undefined) return { error: "a 'recorded' fixture must say where it was recorded (recording)" }
  if (typeof f.task !== 'string' || !f.task.trim() || f.task.length > 5000) return { error: 'task must be 1-5000 characters' }
  if (!Array.isArray(f.tools) || f.tools.length > 20) return { error: 'tools must be a list of at most 20' }
  const toolNames = new Set<string>()
  for (const tool of f.tools) {
    const t = tool as Record<string, unknown>
    if (!t || typeof t.name !== 'string' || !/^[A-Za-z][\w.-]{0,63}$/.test(t.name) || toolNames.has(t.name)) return { error: 'every tool needs a unique plain name' }
    toolNames.add(t.name)
    if (t.error !== undefined && typeof t.error !== 'string') return { error: `tool ${t.name}: error must be text` }
  }
  if (!Array.isArray(f.turns) || f.turns.length < 1 || f.turns.length > 30) return { error: 'turns must hold 1-30 recorded turns' }
  for (const turn of f.turns) {
    const t = turn as Record<string, unknown>
    if (!t || typeof t !== 'object' || ('http' in t ? false : t.text !== undefined && typeof t.text !== 'string')) return { error: 'each turn needs text and/or toolCalls' }
    for (const call of (Array.isArray(t.toolCalls) ? t.toolCalls : []) as Array<Record<string, unknown>>) {
      if (typeof call?.name !== 'string') return { error: 'each tool call needs a name' }
    }
  }
  const e = f.expect as Record<string, unknown> | undefined
  if (!e || typeof e !== 'object') return { error: 'expect is required' }
  const strings = (value: unknown) => Array.isArray(value) && value.length <= 20 && value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 200)
  if (!strings(e.requiredTools) || !strings(e.requiredFacts)) return { error: 'requiredTools and requiredFacts must be short text lists' }
  if ((e.requiredTools as string[]).some(name => !toolNames.has(name))) return { error: 'requiredTools must name tools listed in tools' }
  if (e.forbiddenTools !== undefined && !strings(e.forbiddenTools)) return { error: 'forbiddenTools must be a short text list' }
  if (e.allowedDerived !== undefined && !strings(e.allowedDerived)) return { error: 'allowedDerived must be a short text list' }
  if (!Number.isInteger(e.maxToolCalls) || (e.maxToolCalls as number) < 0 || (e.maxToolCalls as number) > 20) return { error: 'maxToolCalls must be an integer from 0 to 20' }
  if (e.expectFail !== undefined && !(Array.isArray(e.expectFail) && e.expectFail.every(item => QUALITY_METRICS.includes(item as QualityMetric)))) return { error: 'expectFail must list known metrics' }
  return { fixture: raw as QualityFixture }
}
