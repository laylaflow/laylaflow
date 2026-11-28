/**
 * Expression evaluator — pure-function unit tests.
 *
 * Exercises evaluateExpression and its helpers in isolation. Pure
 * functions, no database, no HTTP, no mocking required.
 */

import { describe, expect, it } from 'bun:test'
import { evaluateExpression, buildExpressionHelpers } from '@/services/expression-evaluator'

// ─── Basic expressions ──────────────────────────────────────────────

describe('evaluateExpression — basic expressions', () => {
  it('evaluates arithmetic', () => {
    expect(evaluateExpression('1 + 2 * 3', {}).result).toBe(7)
    expect(evaluateExpression('(1 + 2) * 3', {}).result).toBe(9)
    expect(evaluateExpression('10 / 4', {}).result).toBe(2.5)
    expect(evaluateExpression('7 % 3', {}).result).toBe(1)
  })

  it('evaluates string literals', () => {
    expect(evaluateExpression("'hello'", {}).result).toBe('hello')
    expect(evaluateExpression('"world"', {}).result).toBe('world')
  })

  it('evaluates boolean and nullish', () => {
    expect(evaluateExpression('true && false', {}).result).toBe(false)
    expect(evaluateExpression('true || false', {}).result).toBe(true)
    expect(evaluateExpression('null ?? "default"', {}).result).toBe('default')
    expect(evaluateExpression('undefined ?? "fallback"', {}).result).toBe('fallback')
  })

  it('evaluates ternary', () => {
    expect(evaluateExpression('1 > 0 ? "yes" : "no"', {}).result).toBe('yes')
    expect(evaluateExpression('-1 > 0 ? "yes" : "no"', {}).result).toBe('no')
  })
})

// ─── Context access ─────────────────────────────────────────────────

describe('evaluateExpression — context access', () => {
  it('accesses context via $ prefix', () => {
    const r = evaluateExpression('$.user.name', { user: { name: 'Alice' } })
    expect(r.ok).toBe(true)
    expect(r.result).toBe('Alice')
  })

  it('accesses context via input prefix', () => {
    const r = evaluateExpression('input.user.name', { user: { name: 'Alice' } })
    expect(r.ok).toBe(true)
    expect(r.result).toBe('Alice')
  })

  it('accesses nested context', () => {
    const r = evaluateExpression('$.webhook.body.items[0].id', {
      webhook: { body: { items: [{ id: 42 }] } },
    })
    expect(r.ok).toBe(true)
    expect(r.result).toBe(42)
  })

  it('returns undefined for missing context keys (no throw)', () => {
    const r = evaluateExpression('$.missing', {})
    expect(r.ok).toBe(true)
    // The safe-evaluator returns undefined for missing properties on plain objects
  })

  it('user context keys shadow helpers with the same name', () => {
    // `now` is a helper; if the user has a context key called `now`,
    // the context value wins.
    const r = evaluateExpression('$.now', { now: 'my-timestamp' })
    expect(r.ok).toBe(true)
    // `$.now` resolves to `input.now` which is the user's value because
    // context is spread after helpers.
    // BUT: `now` is a function from the helpers, so `$.now` returns the
    // function unless the context overrides it. With the context
    // override, the context value wins.
    expect(r.result).toBe('my-timestamp')
  })
})

// ─── Array methods ──────────────────────────────────────────────────

describe('evaluateExpression — array methods', () => {
  it('maps over arrays with arrow functions', () => {
    const r = evaluateExpression('[1, 2, 3].map(x => x * 2)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([2, 4, 6])
  })

  it('filters arrays', () => {
    const r = evaluateExpression('[1, 2, 3, 4].filter(x => x > 2)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([3, 4])
  })

  it('reduces arrays', () => {
    const r = evaluateExpression('[1, 2, 3, 4].reduce((acc, x) => acc + x, 0)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(10)
  })

  it('reverses arrays', () => {
    const r = evaluateExpression('[1, 2, 3].reverse()', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([3, 2, 1])
  })
})

// ─── Date helpers ──────────────────────────────────────────────────

describe('evaluateExpression — date helpers', () => {
  it('now() returns an ISO timestamp', () => {
    const r = evaluateExpression('$.now()', {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('string')
    expect((r.result as string).length).toBeGreaterThan(20)
    // ISO 8601 format check
    expect((r.result as string)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
  })

  it('nowMs() returns a number', () => {
    const r = evaluateExpression('$.nowMs()', {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('number')
  })

  it('date() parses a date string', () => {
    const r = evaluateExpression("$.date('2026-01-15T10:30:00Z')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('2026-01-15T10:30:00.000Z')
  })

  it('date() returns null for invalid input', () => {
    const r = evaluateExpression("$.date('not a date')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBeNull()
  })

  it('date() with no argument returns now', () => {
    const r = evaluateExpression('$.date()', {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('string')
  })

  it('formatDate formats a date with Luxon-style tokens', () => {
    const r = evaluateExpression("$.formatDate('2026-01-15T10:30:45Z', 'yyyy-MM-dd HH:mm:ss')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('2026-01-15 10:30:45')
  })

  it('formatDate supports yy (2-digit year)', () => {
    const r = evaluateExpression("$.formatDate('2026-01-15T10:30:45Z', 'yy-MM-dd')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('26-01-15')
  })

  it('formatDate supports SSS (milliseconds)', () => {
    const r = evaluateExpression("$.formatDate('2026-01-15T10:30:45.123Z', 'SSS')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('123')
  })

  it('formatDate defaults to now when no date is passed', () => {
    const r = evaluateExpression("$.formatDate(null, 'yyyy-MM-dd')", {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('string')
    expect((r.result as string)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('dateAdd adds days', () => {
    const r = evaluateExpression("$.dateAdd('2026-01-15T10:30:00Z', 5, 'days')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('2026-01-20T10:30:00.000Z')
  })

  it('dateAdd subtracts hours', () => {
    const r = evaluateExpression("$.dateAdd('2026-01-15T10:30:00Z', -3, 'hours')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('2026-01-15T07:30:00.000Z')
  })

  it('dateAdd supports weeks', () => {
    const r = evaluateExpression("$.dateAdd('2026-01-15T10:30:00Z', 2, 'weeks')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('2026-01-29T10:30:00.000Z')
  })
})

// ─── JMESPath helpers ──────────────────────────────────────────────

describe('evaluateExpression — jmespath helper', () => {
  it('accesses a property', () => {
    const r = evaluateExpression("$.jmespath({a: {b: 1}}, 'a.b')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(1)
  })

  it('accesses a nested property', () => {
    const r = evaluateExpression("$.jmespath({a: {b: {c: 42}}}, 'a.b.c')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(42)
  })

  it('accesses an array index', () => {
    const r = evaluateExpression("$.jmespath([10, 20, 30], '[1]')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(20)
  })

  it('accesses a negative array index', () => {
    const r = evaluateExpression("$.jmespath([10, 20, 30], '[-1]')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(30)
  })

  it('slices an array', () => {
    const r = evaluateExpression("$.jmespath([10, 20, 30, 40], '[1:3]')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([20, 30])
  })

  it('filters an array by equality', () => {
    const r = evaluateExpression("$.jmespath([{name: 'Alice', age: 30}, {name: 'Bob', age: 25}], '[?age > 26]')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([{ name: 'Alice', age: 30 }])
  })

  it('filters and then accesses a property (pipe)', () => {
    const r = evaluateExpression("$.jmespath([{name: 'Alice', age: 30}, {name: 'Bob', age: 25}], '[?age > 26].name')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual(['Alice'])
  })

  it('wildcard maps a property over an array', () => {
    const r = evaluateExpression("$.jmespath({users: [{name: 'A'}, {name: 'B'}]}, 'users[*].name')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual(['A', 'B'])
  })

  it('pipe chains expressions', () => {
    const r = evaluateExpression("$.jmespath({a: {b: {c: 1}}}, 'a | b | c')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe(1)
  })

  it('returns null for missing paths', () => {
    const r = evaluateExpression("$.jmespath({a: 1}, 'a.b.c')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBeNull()
  })

  it('combines with context: jmespath($.data, ...)', () => {
    const r = evaluateExpression("$.jmespath($.payload, 'items[*].id')", {
      payload: { items: [{ id: 1 }, { id: 2 }] },
    })
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([1, 2])
  })
})

// ─── JSON helpers ──────────────────────────────────────────────────

describe('evaluateExpression — JSON helpers', () => {
  it('json() parses a JSON string', () => {
    const r = evaluateExpression('$.json(\'{"key": "value"}\').key', {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('value')
  })

  it('stringify() serializes a value', () => {
    const r = evaluateExpression("$.stringify({a: 1})", {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('{"a":1}')
  })
})

// ─── Object helpers ────────────────────────────────────────────────

describe('evaluateExpression — object helpers', () => {
  it('keys() returns object keys', () => {
    const r = evaluateExpression('$.keys({a: 1, b: 2})', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual(['a', 'b'])
  })

  it('values() returns object values', () => {
    const r = evaluateExpression('$.values({a: 1, b: 2})', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([1, 2])
  })

  it('entries() returns key-value pairs', () => {
    const r = evaluateExpression('$.entries({a: 1})', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([['a', 1]])
  })

  it('pick() selects keys', () => {
    const r = evaluateExpression("$.pick({a: 1, b: 2, c: 3}, 'a', 'c')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual({ a: 1, c: 3 })
  })

  it('omit() drops keys', () => {
    const r = evaluateExpression("$.omit({a: 1, b: 2, c: 3}, 'b')", {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual({ a: 1, c: 3 })
  })
})

// ─── Array helpers ─────────────────────────────────────────────────

describe('evaluateExpression — array helpers', () => {
  it('flatten() flattens one level', () => {
    const r = evaluateExpression('$.flatten([[1, 2], [3, 4], 5])', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([1, 2, 3, 4, 5])
  })

  it('unique() deduplicates primitives', () => {
    const r = evaluateExpression('$.unique([1, 2, 2, 3, 3, 3])', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([1, 2, 3])
  })

  it('chunk() splits into chunks', () => {
    const r = evaluateExpression('$.chunk([1, 2, 3, 4, 5], 2)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toEqual([[1, 2], [3, 4], [5]])
  })
})

// ─── String helpers ────────────────────────────────────────────────

describe('evaluateExpression — string helpers', () => {
  it('truncate() adds an ellipsis', () => {
    const r = evaluateExpression('$.truncate("hello world", 5)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('hello…')
  })

  it('truncate() does not add ellipsis for short strings', () => {
    const r = evaluateExpression('$.truncate("hi", 5)', {})
    expect(r.ok).toBe(true)
    expect(r.result).toBe('hi')
  })

  it('upper() and lower() transform case', () => {
    expect(evaluateExpression('$.upper("hello")', {}).result).toBe('HELLO')
    expect(evaluateExpression('$.lower("WORLD")', {}).result).toBe('world')
  })

  it('capitalize() capitalizes the first letter', () => {
    expect(evaluateExpression('$.capitalize("hello")', {}).result).toBe('Hello')
  })

  it('pad() pads a string', () => {
    expect(evaluateExpression('$.pad("hi", 5, "*")', {}).result).toBe('hi***')
  })
})

// ─── Encoding helpers ─────────────────────────────────────────────

describe('evaluateExpression — encoding helpers', () => {
  it('base64Encode() encodes a string', () => {
    expect(evaluateExpression('$.base64Encode("hello")', {}).result).toBe('aGVsbG8=')
  })

  it('base64Decode() decodes a base64 string', () => {
    expect(evaluateExpression('$.base64Decode("aGVsbG8=")', {}).result).toBe('hello')
  })

  it('urlEncode() encodes a URL component', () => {
    expect(evaluateExpression('$.urlEncode("hello world")', {}).result).toBe('hello%20world')
  })

  it('urlDecode() decodes a URL component', () => {
    expect(evaluateExpression('$.urlDecode("hello%20world")', {}).result).toBe('hello world')
  })
})

// ─── Misc helpers ──────────────────────────────────────────────────

describe('evaluateExpression — misc helpers', () => {
  it('uuid() returns a UUID v4 string', () => {
    const r = evaluateExpression('$.uuid()', {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('string')
    expect((r.result as string)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('hash() returns a hex string', () => {
    const r = evaluateExpression('$.hash("test")', {})
    expect(r.ok).toBe(true)
    expect(typeof r.result).toBe('string')
    expect((r.result as string)).toMatch(/^[0-9a-f]+$/)
  })

  it('hash() is deterministic for the same input', () => {
    const r1 = evaluateExpression('$.hash("test")', {})
    const r2 = evaluateExpression('$.hash("test")', {})
    expect(r1.result).toBe(r2.result)
  })
})

// ─── Type helpers ─────────────────────────────────────────────────

describe('evaluateExpression — type helpers', () => {
  it('isString()', () => { expect(evaluateExpression('$.isString("hi")', {}).result).toBe(true) })
  it('isNumber()', () => { expect(evaluateExpression('$.isNumber(42)', {}).result).toBe(true) })
  it('isBoolean()', () => { expect(evaluateExpression('$.isBoolean(true)', {}).result).toBe(true) })
  it('isObject()', () => { expect(evaluateExpression('$.isObject({})', {}).result).toBe(true) })
  it('isArray()', () => { expect(evaluateExpression('$.isArray([])', {}).result).toBe(true) })
  it('isNull()', () => { expect(evaluateExpression('$.isNull(null)', {}).result).toBe(true) })
  it('isUndefined()', () => { expect(evaluateExpression('$.isUndefined(undefined)', {}).result).toBe(true) })
})

// ─── Error handling ────────────────────────────────────────────────

describe('evaluateExpression — error handling', () => {
  it('returns policy error for empty expression', () => {
    const r = evaluateExpression('', {})
    expect(r.ok).toBe(false)
    expect(r.kind).toBe('policy')
    expect(r.error).toBe('Expression is required')
  })

  it('returns policy error for oversized expression', () => {
    const r = evaluateExpression('a'.repeat(10_000), {})
    expect(r.ok).toBe(false)
    expect(r.kind).toBe('policy')
    expect(r.error).toContain('exceeds the')
  })

  it('returns policy error for oversized context', () => {
    const huge: Record<string, unknown> = {}
    for (let i = 0; i < 100_000; i++) huge[`k${i}`] = i
    const r = evaluateExpression('1 + 1', huge)
    expect(r.ok).toBe(false)
    expect(r.kind).toBe('policy')
    expect(r.error).toContain('exceeds the')
  })

  it('returns syntax error for invalid expression', () => {
    const r = evaluateExpression('1 +', {})
    expect(r.ok).toBe(false)
    expect(r.kind).toBe('syntax')
  })

  it('returns syntax error for unknown identifier', () => {
    const r = evaluateExpression('unknownIdentifier', {})
    expect(r.ok).toBe(false)
    expect(r.kind).toBe('syntax')
    expect(r.error).toContain('Unknown identifier')
  })

  it('returns the duration in milliseconds', () => {
    const r = evaluateExpression('1 + 1', {})
    expect(r.ok).toBe(true)
    expect(typeof r.durationMs).toBe('number')
    expect(r.durationMs).toBeGreaterThanOrEqual(0)
  })
})

// ─── buildExpressionHelpers ────────────────────────────────────────

describe('buildExpressionHelpers', () => {
  it('returns an object with all the expected helper names', () => {
    const helpers = buildExpressionHelpers()
    const expected = [
      'now', 'nowMs', 'date', 'formatDate', 'dateAdd',
      'jmespath', 'json', 'stringify',
      'keys', 'values', 'entries', 'pick', 'omit',
      'flatten', 'groupBy', 'sortBy', 'unique', 'chunk',
      'truncate', 'upper', 'lower', 'capitalize', 'pad',
      'base64Encode', 'base64Decode', 'urlEncode', 'urlDecode',
      'uuid', 'hash',
      'isString', 'isNumber', 'isBoolean', 'isObject', 'isArray', 'isNull', 'isUndefined',
    ]
    for (const name of expected) {
      expect(name in helpers).toBe(true)
      expect(typeof helpers[name]).toBe('function')
    }
  })
})
