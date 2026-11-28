/**
 * Expression evaluator — Gap #2 item 2: "Zero-Friction Expression Editor".
 *
 * Source-level contract tests for the new service and route. Pure-
 * function unit tests for the evaluator and its JMESPath subset live in
 * 244-expression-evaluator-unit.test.ts.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('expression-evaluator service — source contract', () => {
  const source = () => readSource('src/services/expression-evaluator.ts')

  it('exports evaluateExpression, buildExpressionHelpers, and the result type', () => {
    const src = source()
    expect(src).toContain('export function evaluateExpression')
    expect(src).toContain('export function buildExpressionHelpers')
    expect(src).toContain('export interface ExpressionEvalResult')
  })

  it('uses the existing safeEval restricted-expression evaluator (no eval, no new Function)', () => {
    expect(source()).toContain("import { safeEval, SafeEvalError } from './safe-evaluator'")
  })

  it('bounds expression, context, and result sizes', () => {
    const src = source()
    expect(src).toContain('MAX_EXPRESSION_BYTES = 8 * 1024')
    expect(src).toContain('MAX_CONTEXT_BYTES = 512 * 1024')
    expect(src).toContain('MAX_RESULT_BYTES = 64 * 1024')
  })

  it('injects helpers at the TOP level of the input (not under a reserved key)', () => {
    expect(source()).toContain('const input = { ...helpers, ...context }')
  })

  it('user context keys take precedence over helpers on name collision', () => {
    const src = source()
    // The helpers are spread first; the context is spread second, so
    // context keys shadow helper keys with the same name.
    expect(src).toContain("{ ...helpers, ...context }")
  })

  it('returns a structured result with ok/kind/error/durationMs', () => {
    const src = source()
    expect(src).toContain("return { ok: true, result, durationMs: Date.now() - start }")
    expect(src).toContain("return { ok: false, kind, error: e instanceof Error ? e.message : 'Evaluation failed', durationMs: Date.now() - start }")
  })

  it('maps SafeEvalError to syntax kind, other errors to runtime kind', () => {
    const src = source()
    expect(src).toContain("const kind: ExpressionEvalResult['kind'] = e instanceof SafeEvalError ? 'syntax' : 'runtime'")
  })
})

describe('expression-evaluator service — helper functions', () => {
  const source = () => readSource('src/services/expression-evaluator.ts')

  it('includes date helpers: now, nowMs, date, formatDate, dateAdd', () => {
    const src = source()
    expect(src).toContain('now: () => new Date().toISOString()')
    expect(src).toContain('nowMs: () => Date.now()')
    expect(src).toContain('date: (value?: unknown)')
    expect(src).toContain('formatDate: (dateValue: unknown, format: unknown)')
    expect(src).toContain('dateAdd: (dateValue: unknown, amount: unknown, unit: unknown)')
  })

  it('formatDate supports Luxon-style tokens: yyyy, MM, dd, HH, mm, ss, SSS', () => {
    const src = source()
    expect(src).toContain('yyyy')
    expect(src).toContain('MM')
    expect(src).toContain('dd')
    expect(src).toContain('HH')
    expect(src).toContain('mm')
    expect(src).toContain('ss')
    expect(src).toContain('SSS')
  })

  it('dateAdd supports milliseconds, seconds, minutes, hours, days, weeks', () => {
    const src = source()
    expect(src).toContain("'milliseconds'")
    expect(src).toContain("'seconds'")
    expect(src).toContain("'minutes'")
    expect(src).toContain("'hours'")
    expect(src).toContain("'days'")
    expect(src).toContain("'weeks'")
  })

  it('includes JMESPath-style JSON filtering', () => {
    const src = source()
    expect(src).toContain('jmespath: (data: unknown, expression: unknown)')
    expect(src).toContain('function jmespathEval(data: unknown, expression: string)')
  })

  it('JMESPath supports property access, wildcards, array indexing, filters, flatten, pipe', () => {
    const src = source()
    expect(src).toContain('splitTopLevel(expression, \'|\')')
    expect(src).toContain('parseJmespathSegments')
    expect(src).toContain('parseJmespathFilter')
    // Filter operators
    expect(src).toContain("'=='")
    expect(src).toContain("'!='")
    expect(src).toContain("'<'")
    expect(src).toContain("'>'")
  })

  it('includes JSON helpers: json (parse), stringify', () => {
    const src = source()
    expect(src).toContain('json: (value: unknown)')
    expect(src).toContain('stringify: (value: unknown)')
  })

  it('includes object helpers: keys, values, entries, pick, omit', () => {
    const src = source()
    expect(src).toContain('keys: (obj: unknown)')
    expect(src).toContain('values: (obj: unknown)')
    expect(src).toContain('entries: (obj: unknown)')
    expect(src).toContain('pick: (obj: unknown, ...keys')
    expect(src).toContain('omit: (obj: unknown, ...keys')
  })

  it('includes array helpers: flatten, groupBy, sortBy, unique, chunk', () => {
    const src = source()
    expect(src).toContain('flatten: (arr: unknown)')
    expect(src).toContain('groupBy: (arr: unknown, keyFn: unknown)')
    expect(src).toContain('sortBy: (arr: unknown, keyFn: unknown)')
    expect(src).toContain('unique: (arr: unknown)')
    expect(src).toContain('chunk: (arr: unknown, size: unknown)')
  })

  it('includes string helpers: truncate, upper, lower, capitalize, pad', () => {
    const src = source()
    expect(src).toContain('truncate: (str: unknown, len: unknown)')
    expect(src).toContain('upper: (str: unknown)')
    expect(src).toContain('lower: (str: unknown)')
    expect(src).toContain('capitalize: (str: unknown)')
    expect(src).toContain('pad: (str: unknown, len: unknown, char: unknown)')
  })

  it('includes encoding helpers: base64Encode, base64Decode, urlEncode, urlDecode', () => {
    const src = source()
    expect(src).toContain('base64Encode: (str: unknown)')
    expect(src).toContain('base64Decode: (str: unknown)')
    expect(src).toContain('urlEncode: (str: unknown)')
    expect(src).toContain('urlDecode: (str: unknown)')
  })

  it('includes uuid and hash helpers', () => {
    const src = source()
    expect(src).toContain('uuid: ()')
    expect(src).toContain('hash: (str: unknown)')
  })

  it('includes type helpers: isString, isNumber, isBoolean, isObject, isArray, isNull, isUndefined', () => {
    const src = source()
    expect(src).toContain('isString: (v: unknown)')
    expect(src).toContain('isNumber: (v: unknown)')
    expect(src).toContain('isBoolean: (v: unknown)')
    expect(src).toContain('isObject: (v: unknown)')
    expect(src).toContain('isArray: (v: unknown)')
    expect(src).toContain('isNull: (v: unknown)')
    expect(src).toContain('isUndefined: (v: unknown)')
  })

  it('all helpers are pure functions — no network, filesystem, or process access', () => {
    const src = source()
    // The helpers file must not import fetch, http, https, fs, or process
    expect(src).not.toMatch(/import.*from\s+['"](?:node:)?(?:fetch|http|https|fs|child_process)['"]/)
    // The helpers must not access process.env (the evaluator service may
    // access env for limits, but the helpers themselves must not).
    const helpersStart = src.indexOf('export function buildExpressionHelpers')
    const helpersEnd = src.indexOf('function applyLuxonFormat')
    const helpersBlock = src.slice(helpersStart, helpersEnd)
    expect(helpersBlock).not.toContain('process.env')
    expect(helpersBlock).not.toContain('require(')
  })
})

describe('POST /api/v1/expressions/evaluate — route contract', () => {
  const source = () => readSource('src/app/api/v1/expressions/evaluate/route.ts')

  it('uses the shared handler wrapper and exports POST', () => {
    const src = source()
    expect(src).toContain('const handlers = createHandlers({')
    expect(src).toContain('export const { POST } = handlers')
  })

  it('gates members and above', () => {
    expect(source()).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
  })

  it('rate limits per user (10 / 10s) with fail-closed on limiter unavailability', () => {
    const src = source()
    expect(src).toContain("checkRateLimit(`expression-evaluate:${ctx.userId}`, 10, 10_000)")
    expect(src).toContain("serviceUnavailable('Expression evaluator rate limiter unavailable')")
  })

  it('bounds the request body to 600 KB', () => {
    expect(source()).toContain('readBoundedRequestJson(req, MAX_BODY_BYTES)')
    expect(source()).toContain('MAX_BODY_BYTES = 600 * 1024')
  })

  it('requires expression and context', () => {
    const src = source()
    expect(src).toContain("'expression is required'")
    expect(src).toContain("'context is required and must be a JSON object'")
  })

  it('delegates to evaluateExpression and returns the structured result', () => {
    const src = source()
    expect(src).toContain('evaluateExpression(expression, context as Record<string, unknown>)')
    expect(src).toContain('return ok({ ok: false, kind: result.kind, error: result.error, durationMs: result.durationMs })')
    expect(src).toContain('return ok({ ok: true, result: result.result, durationMs: result.durationMs })')
  })
})

describe('OpenAPI inventory — expression evaluator route', () => {
  it('declares the new route', () => {
    const spec = JSON.parse(readSource('src/app/api/v1/docs/openapi.generated.json'))
    expect(spec.paths['/api/v1/expressions/evaluate']).toBeDefined()
    expect(spec.paths['/api/v1/expressions/evaluate'].post).toBeDefined()
  })
})
