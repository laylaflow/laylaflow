import { createHandlers, ok, badRequest, forbidden, rateLimited, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { evaluateExpression } from '@/services/expression-evaluator'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'

/**
 * POST /api/v1/expressions/evaluate
 *
 * Live preview for the expression/mapping editor. The UI calls this
 * route as the user types — debounced — and shows the live-evaluated
 * output next to the expression input.
 *
 * Body:
 *   {
 *     expression: string (the restricted-expression code, max 8 KB),
 *     context: Record<string, unknown> (the data available as top-level
 *       identifiers inside the expression; usually the pinned node
 *       outputs + last-run outputs + trigger data, max 512 KB)
 *   }
 *
 * The expression is evaluated with the same restricted-expression
 * evaluator the `code` node uses (no eval, no new Function, no dynamic
 * code execution). Helper functions (date, formatDate, dateAdd, jmespath,
 * json, stringify, keys, values, entries, pick, omit, flatten, groupBy,
 * sortBy, unique, chunk, truncate, upper, lower, capitalize, pad,
 * base64Encode, base64Decode, urlEncode, urlDecode, uuid, hash, type
 * helpers) are injected at the TOP level of the input alongside the
 * user's context keys, so they are callable as `$.jmespath(data, 'field')`
 * or `input.formatDate(ts, 'yyyy')`. The user's context keys take
 * precedence over helpers on name collision.
 *
 * Rate-limited per user (10 requests / 10 seconds). Member-and-above.
 * The expression and context are bounded; the result is bounded to 64 KB.
 */
const MAX_BODY_BYTES = 600 * 1024

const handlers = createHandlers({
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin', 'member']); if (denial) return denial

    // Rate limit per user — the UI debounces, but a determined user
    // could still flood the endpoint. 10 requests / 10 seconds is
    // generous enough for live-preview typing.
    try {
      const limit = await checkRateLimit(`expression-evaluate:${ctx.userId}`, 10, 10_000)
      if (!limit.allowed) return rateLimited(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('Expression evaluator rate limiter unavailable')
    }

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const expression = typeof body.expression === 'string' ? body.expression : ''
    const context = body.context
    if (!expression) return badRequest('expression is required')
    if (!context || typeof context !== 'object' || Array.isArray(context)) {
      return badRequest('context is required and must be a JSON object')
    }

    const result = evaluateExpression(expression, context as Record<string, unknown>)
    if (!result.ok) {
      return ok({ ok: false, kind: result.kind, error: result.error, durationMs: result.durationMs })
    }
    return ok({ ok: true, result: result.result, durationMs: result.durationMs })
  },
})

export const { POST } = handlers
