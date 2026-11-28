import { createHandlers, ok, badRequest, serverError, forbidden, requireOrgRole } from '@/lib/api-handler'
import { runEvalScenario, type EvalScenario, type EvalReport, type EvalScenarioResult } from '@/services/agent-eval'
import { runQualitySuite, type QualityFixture, type QualityReport, parseQualityFixture } from '@/services/agent-eval-quality'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * POST /api/v1/ai/agent/eval
 *
 * Run a batch evaluation of an AI agent against multiple sample inputs.
 * The user provides either:
 *   - `scenarios`: an array of EvalScenario objects (scripted tool calls +
 *     expected checks), or
 *   - `fixtures`: an array of QualityFixture objects (transcript grading).
 *
 * Returns a report with pass/fail counts, per-category scores, and
 * per-fixture results. The caller can compare different models, prompts,
 * or tool configurations by running the same evaluation suite with
 * different inputs.
 *
 * Owner/admin only — evaluation runs scripted scenarios (no real API
 * calls; the LLM responses are scripted).
 *
 * Body:
 *   {
 *     scenarios?: EvalScenario[],
 *     fixtures?: QualityFixture[]
 *   }
 */
const MAX_BODY_BYTES = 1 * 1024 * 1024 // 1 MB

const handlers = createHandlers({
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    try {
      const limit = await checkRateLimit(`agent-eval:${ctx.userId}`, 10, 60_000)
      if (!limit.allowed) return forbidden('Agent evaluation rate limit reached')
    } catch {
      return serverError('Agent evaluation rate limiter unavailable')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const scenariosRaw = Array.isArray(body.scenarios) ? body.scenarios : null
    const fixturesRaw = Array.isArray(body.fixtures) ? body.fixtures : null
    if (!scenariosRaw && !fixturesRaw) {
      return badRequest('Provide either "scenarios" or "fixtures" array')
    }

    const results: {
      scenarioReport?: EvalReport
      qualityReport?: QualityReport
    } = {}

    // Run scenario evaluations
    if (scenariosRaw) {
      try {
        const scenarios = scenariosRaw as EvalScenario[]
        if (scenarios.length === 0) return badRequest('Scenarios array is empty')
        if (scenarios.length > 100) return badRequest('Maximum 100 scenarios per evaluation run')

        const scenarioResults: EvalScenarioResult[] = []
        for (const scenario of scenarios) {
          const result = await runEvalScenario(scenario)
          scenarioResults.push(result)
        }

        const total = scenarioResults.length
        const passed = scenarioResults.filter(r => r.passed).length
        const failed = total - passed
        const passRate = total > 0 ? passed / total : 0
        const byCategory: Record<string, { total: number; passed: number }> = {}
        for (const result of scenarioResults) {
          const cat = result.category || 'uncategorized'
          if (!byCategory[cat]) byCategory[cat] = { total: 0, passed: 0 }
          byCategory[cat].total++
          if (result.passed) byCategory[cat].passed++
        }

        results.scenarioReport = {
          total, passed, failed, passRate,
          byCategory,
          results: scenarioResults,
          failures: scenarioResults.filter(r => !r.passed),
        }
      } catch (err) {
        log.error({ error: err }, 'Agent evaluation scenarios failed')
        return serverError('Failed to run evaluation scenarios')
      }
    }

    // Run quality fixture evaluations
    if (fixturesRaw) {
      try {
        const fixtures: QualityFixture[] = []
        for (const raw of fixturesRaw) {
          const parsed = parseQualityFixture(raw)
          if ('error' in parsed) return badRequest(`Invalid quality fixture: ${parsed.error}`)
          fixtures.push(parsed.fixture)
        }
        if (fixtures.length === 0) return badRequest('Fixtures array is empty')
        if (fixtures.length > 100) return badRequest('Maximum 100 fixtures per evaluation run')

        results.qualityReport = await runQualitySuite(fixtures)
      } catch (err) {
        log.error({ error: err }, 'Agent evaluation quality fixtures failed')
        return serverError('Failed to run quality fixture evaluation')
      }
    }

    log.info({
      scenarioCount: results.scenarioReport?.total,
      fixtureCount: results.qualityReport?.goodFixtures,
    }, 'Agent evaluation completed')

    return ok(results)
  },
})

export const { POST } = handlers
