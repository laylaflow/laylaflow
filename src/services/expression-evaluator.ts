/**
 * Expression evaluator — live preview for the expression/mapping editor.
 *
 * Closes Gap #2 item 2 from the n8n competitive breakdown: "Zero-Friction
 * Expression Editor: Upgrade your expression/mapping inputs so users get
 * instant live output previews as they type, alongside built-in helper
 * functions (like Luxon for dates or JMESPath for JSON filtering) inside
 * your js-sandbox."
 *
 * The service wraps the existing `safeEval` restricted-expression
 * evaluator (no eval(), no new Function(), no dynamic code execution)
 * with a set of production-grade helper functions that the editor UI
 * calls as the user types — debounced — to show the live-evaluated
 * output next to the expression input.
 *
 * Helper functions injected as the `input` context:
 *   - date(value?): parse a date string or return now() → ISO timestamp
 *   - formatDate(date, format): Luxon-style format string (yyyy, MM, dd, HH, mm, ss, SSS)
 *   - now(): current ISO timestamp
 *   - nowMs(): current epoch milliseconds
 *   - jmespath(data, expression): JMESPath-style JSON filtering (subset)
 *   - json(string): JSON.parse
 *   - stringify(value): JSON.stringify
 *   - keys(object), values(object), entries(object): Object helpers
 *   - pick(object, ...keys): pick keys from an object
 *   - omit(object, ...keys): omit keys from an object
 *   - flatten(array): flatten one level
 *   - groupBy(array, keyFn): group by a key
 *   - sortBy(array, keyFn): sort by a key
 *   - unique(array): deduplicate primitives
 *   - chunk(array, size): split into chunks
 *   - truncate(str, len): truncate with ellipsis
 *   - upper(str), lower(str), capitalize(str): string transforms
 *   - pad(str, len, char): pad a string
 *   - base64Encode(str), base64Decode(str): base64 helpers
 *   - urlEncode(str), urlDecode(str): URL encoding helpers
 *   - uuid(): generate a UUID
 *   - hash(str): simple hash (non-cryptographic, for dedup only)
 *
 * The helpers are pure functions of their inputs; the evaluator never
 * calls the network, the filesystem, or the process environment. The
 * JMESPath subset supports: property access (a.b.c), wildcards (*.field),
 * array indexing ([0], [-1]), filters ([?field == 'value']), flatten ([]
 * or [*]), and pipe (a | b). The full JMESPath spec is out of scope; the
 * subset covers the 95% case a workflow author needs.
 *
 * Security:
 *   - The evaluator is `safeEval` (no eval, no new Function, no dynamic
 *     code). The helpers are JSON-serializable pure functions; they never
 *     touch the network, filesystem, or process.
 *   - The expression is bounded to 8 KB; the context is bounded to 512 KB.
 *   - The result is bounded to 64 KB.
 *   - The evaluator has a hard wall-clock deadline (the underlying safeEval
 *     runs synchronously; the route layer applies its own 5s timeout).
 */

import { safeEval, SafeEvalError } from './safe-evaluator'

/** Max expression size, in bytes. */
const MAX_EXPRESSION_BYTES = 8 * 1024
/** Max context size, in bytes. */
const MAX_CONTEXT_BYTES = 512 * 1024
/** Max result size, in bytes. */
const MAX_RESULT_BYTES = 64 * 1024

export interface ExpressionEvalResult {
  ok: boolean
  /** The evaluated result (when ok). */
  result?: unknown
  /** The error kind (when not ok). */
  kind?: 'syntax' | 'runtime' | 'policy' | 'timeout'
  /** The error message (when not ok). */
  error?: string
  /** Wall-clock duration in ms. */
  durationMs: number
}

/**
 * Build the helper-function context that the evaluator injects as the
 * `input` parameter to safeEval. Each helper is a pure function of its
 * arguments; none touch the network, filesystem, or process.
 *
 * Exported so the contract test can assert against the set of helpers
 * without duplicating the list.
 */
export function buildExpressionHelpers(): Record<string, unknown> {
  return {
    // ─── Date helpers (Luxon-style subset) ────────────────────────────
    now: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    date: (value?: unknown) => {
      if (value === undefined) return new Date().toISOString()
      if (value === null || value === '') return null
      if (value instanceof Date) return value.toISOString()
      const d = new Date(typeof value === 'number' ? value : String(value))
      return Number.isNaN(d.getTime()) ? null : d.toISOString()
    },
    formatDate: (dateValue: unknown, format: unknown) => {
      if (typeof format !== 'string') throw new SafeEvalError('formatDate requires a string format')
      let d: Date
      if (dateValue instanceof Date) d = dateValue
      else if (typeof dateValue === 'number') d = new Date(dateValue)
      else if (typeof dateValue === 'string' && dateValue) d = new Date(dateValue)
      else if (dateValue === null || dateValue === undefined || dateValue === '') d = new Date()
      else throw new SafeEvalError('formatDate requires a Date, number, or string')
      if (Number.isNaN(d.getTime())) throw new SafeEvalError('formatDate received an invalid date')
      return applyLuxonFormat(d, format)
    },
    dateAdd: (dateValue: unknown, amount: unknown, unit: unknown) => {
      const n = Number(amount)
      if (!Number.isFinite(n)) throw new SafeEvalError('dateAdd requires a numeric amount')
      const u = String(unit ?? 'milliseconds')
      let d: Date
      if (dateValue instanceof Date) d = new Date(dateValue)
      else if (typeof dateValue === 'number') d = new Date(dateValue)
      else if (typeof dateValue === 'string' && dateValue) d = new Date(dateValue)
      else if (dateValue === null || dateValue === undefined || dateValue === '') d = new Date()
      else throw new SafeEvalError('dateAdd requires a Date, number, or string')
      if (Number.isNaN(d.getTime())) throw new SafeEvalError('dateAdd received an invalid date')
      switch (u) {
        case 'milliseconds': case 'millisecond': case 'ms': d = new Date(d.getTime() + n); break
        case 'seconds': case 'second': case 's': d = new Date(d.getTime() + n * 1000); break
        case 'minutes': case 'minute': case 'm': d = new Date(d.getTime() + n * 60_000); break
        case 'hours': case 'hour': case 'h': d = new Date(d.getTime() + n * 3_600_000); break
        case 'days': case 'day': case 'd': d = new Date(d.getTime() + n * 86_400_000); break
        case 'weeks': case 'week': case 'w': d = new Date(d.getTime() + n * 604_800_000); break
        default: throw new SafeEvalError(`dateAdd unsupported unit: ${u}`)
      }
      return d.toISOString()
    },

    // ─── JMESPath-style JSON filtering (subset) ──────────────────────
    jmespath: (data: unknown, expression: unknown) => {
      if (typeof expression !== 'string' || !expression) throw new SafeEvalError('jmespath requires a string expression')
      return jmespathEval(data, expression)
    },

    // ─── JSON helpers ───────────────────────────────────────────────
    json: (value: unknown) => {
      if (typeof value !== 'string') throw new SafeEvalError('json requires a string input')
      try { return JSON.parse(value) } catch (e) {
        throw new SafeEvalError(`json parse failed: ${e instanceof Error ? e.message : 'invalid JSON'}`)
      }
    },
    stringify: (value: unknown) => {
      try { return JSON.stringify(value) } catch (e) {
        throw new SafeEvalError(`stringify failed: ${e instanceof Error ? e.message : 'non-serializable'}`)
      }
    },

    // ─── Object helpers ─────────────────────────────────────────────
    keys: (obj: unknown) => {
      if (obj === null || obj === undefined) return []
      if (typeof obj !== 'object' || Array.isArray(obj)) throw new SafeEvalError('keys requires an object')
      return Object.keys(obj as Record<string, unknown>)
    },
    values: (obj: unknown) => {
      if (obj === null || obj === undefined) return []
      if (typeof obj !== 'object' || Array.isArray(obj)) throw new SafeEvalError('values requires an object')
      return Object.values(obj as Record<string, unknown>)
    },
    entries: (obj: unknown) => {
      if (obj === null || obj === undefined) return []
      if (typeof obj !== 'object' || Array.isArray(obj)) throw new SafeEvalError('entries requires an object')
      return Object.entries(obj as Record<string, unknown>)
    },
    pick: (obj: unknown, ...keys: unknown[]) => {
      if (obj === null || obj === undefined) return {}
      if (typeof obj !== 'object' || Array.isArray(obj)) throw new SafeEvalError('pick requires an object')
      const out: Record<string, unknown> = {}
      for (const key of keys) {
        if (typeof key !== 'string') continue
        if (key in (obj as Record<string, unknown>)) out[key] = (obj as Record<string, unknown>)[key]
      }
      return out
    },
    omit: (obj: unknown, ...keys: unknown[]) => {
      if (obj === null || obj === undefined) return {}
      if (typeof obj !== 'object' || Array.isArray(obj)) throw new SafeEvalError('omit requires an object')
      const drop = new Set(keys.filter(k => typeof k === 'string') as string[])
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (!drop.has(k)) out[k] = v
      }
      return out
    },

    // ─── Array helpers ──────────────────────────────────────────────
    flatten: (arr: unknown) => {
      if (!Array.isArray(arr)) throw new SafeEvalError('flatten requires an array')
      return (arr as unknown[]).flat(1)
    },
    groupBy: (arr: unknown, keyFn: unknown) => {
      if (!Array.isArray(arr)) throw new SafeEvalError('groupBy requires an array')
      if (typeof keyFn !== 'function') throw new SafeEvalError('groupBy requires a function')
      const out: Record<string, unknown[]> = {}
      for (const item of arr as unknown[]) {
        const key = String((keyFn as (item: unknown) => unknown)(item))
        if (!out[key]) out[key] = []
        out[key].push(item)
      }
      return out
    },
    sortBy: (arr: unknown, keyFn: unknown) => {
      if (!Array.isArray(arr)) throw new SafeEvalError('sortBy requires an array')
      if (typeof keyFn !== 'function') throw new SafeEvalError('sortBy requires a function')
      return [...(arr as unknown[])].sort((a, b) => {
        const av = (keyFn as (item: unknown) => unknown)(a)
        const bv = (keyFn as (item: unknown) => unknown)(b)
        if (av === bv) return 0
        if (av === null || av === undefined) return -1
        if (bv === null || bv === undefined) return 1
        return av < bv ? -1 : 1
      })
    },
    unique: (arr: unknown) => {
      if (!Array.isArray(arr)) throw new SafeEvalError('unique requires an array')
      const seen = new Set<unknown>()
      const out: unknown[] = []
      for (const item of arr as unknown[]) {
        let key: string
        try { key = JSON.stringify(item) } catch { key = String(item) }
        if (!seen.has(key)) { seen.add(key); out.push(item) }
      }
      return out
    },
    chunk: (arr: unknown, size: unknown) => {
      if (!Array.isArray(arr)) throw new SafeEvalError('chunk requires an array')
      const n = Math.trunc(Number(size))
      if (!Number.isFinite(n) || n < 1) throw new SafeEvalError('chunk size must be a positive integer')
      const out: unknown[][] = []
      for (let i = 0; i < (arr as unknown[]).length; i += n) {
        out.push((arr as unknown[]).slice(i, i + n))
      }
      return out
    },

    // ─── String helpers ────────────────────────────────────────────
    truncate: (str: unknown, len: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('truncate requires a string')
      const n = Math.trunc(Number(len))
      if (!Number.isFinite(n) || n < 0) throw new SafeEvalError('truncate length must be a non-negative integer')
      return str.length <= n ? str : str.slice(0, n) + '…'
    },
    upper: (str: unknown) => typeof str === 'string' ? str.toUpperCase() : '',
    lower: (str: unknown) => typeof str === 'string' ? str.toLowerCase() : '',
    capitalize: (str: unknown) => {
      if (typeof str !== 'string' || !str) return str
      return str.charAt(0).toUpperCase() + str.slice(1)
    },
    pad: (str: unknown, len: unknown, char: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('pad requires a string')
      const n = Math.trunc(Number(len))
      if (!Number.isFinite(n) || n < 0) throw new SafeEvalError('pad length must be a non-negative integer')
      const c = typeof char === 'string' && char ? char[0] : ' '
      return str.padEnd(n, c)
    },

    // ─── Encoding helpers ──────────────────────────────────────────
    base64Encode: (str: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('base64Encode requires a string')
      return Buffer.from(str, 'utf8').toString('base64')
    },
    base64Decode: (str: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('base64Decode requires a string')
      try { return Buffer.from(str, 'base64').toString('utf8') } catch (e) {
        throw new SafeEvalError(`base64Decode failed: ${e instanceof Error ? e.message : 'invalid base64'}`)
      }
    },
    urlEncode: (str: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('urlEncode requires a string')
      return encodeURIComponent(str)
    },
    urlDecode: (str: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('urlDecode requires a string')
      try { return decodeURIComponent(str) } catch (e) {
        throw new SafeEvalError(`urlDecode failed: ${e instanceof Error ? e.message : 'invalid URL encoding'}`)
      }
    },

    // ─── Misc helpers ──────────────────────────────────────────────
    uuid: () => {
      // RFC 4122 v4 — use crypto.randomUUID when available, else fall back.
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID()
      }
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0
        const v = c === 'x' ? r : (r & 0x3) | 0x8
        return v.toString(16)
      })
    },
    hash: (str: unknown) => {
      if (typeof str !== 'string') throw new SafeEvalError('hash requires a string')
      // Non-cryptographic FNV-1a hash, for dedup only.
      let h = 0x811c9dc5
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
      }
      return (h >>> 0).toString(16)
    },

    // ─── Type helpers ──────────────────────────────────────────────
    isString: (v: unknown) => typeof v === 'string',
    isNumber: (v: unknown) => typeof v === 'number' && Number.isFinite(v),
    isBoolean: (v: unknown) => typeof v === 'boolean',
    isObject: (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v),
    isArray: (v: unknown) => Array.isArray(v),
    isNull: (v: unknown) => v === null,
    isUndefined: (v: unknown) => v === undefined,
  }
}

/**
 * Luxon-style date format subset.
 * Supports: yyyy, yy, MM, M, dd, d, HH, H, mm, m, ss, s, SSS, S, A.
 *
 * Note on timezone tokens (Z, ZZ): JavaScript's Date object does NOT
 * preserve the timezone offset of the input string — `new Date('2026-01-15T10:30:00+05:00')`
 * stores the absolute UTC time internally and `getTimezoneOffset()`
 * returns the LOCAL machine's offset (always 0 in the UTC sandbox),
 * not the input's offset. So formatting a +05:00 date with the Z
 * token would always produce 'Z', which is wrong. Rather than
 * silently producing wrong output, the Z/ZZ tokens are NOT supported
 * — the user should call `$.now()` or `$.date(value)` for an ISO
 * timestamp with the correct offset, or use the A (epoch millis)
 * token for a timezone-independent value. All date components use
 * the UTC getters (getUTCFullYear, getUTCMonth, etc.) so the output
 * is consistent regardless of the server's local timezone.
 */
function applyLuxonFormat(d: Date, format: string): string {
  const pad = (n: number, len: number) => String(n).padStart(len, '0')
  const replacements: Record<string, string> = {
    yyyy: String(d.getUTCFullYear()),
    yy: String(d.getUTCFullYear()).slice(-2),
    MM: pad(d.getUTCMonth() + 1, 2),
    M: String(d.getUTCMonth() + 1),
    dd: pad(d.getUTCDate(), 2),
    d: String(d.getUTCDate()),
    HH: pad(d.getUTCHours(), 2),
    H: String(d.getUTCHours()),
    mm: pad(d.getUTCMinutes(), 2),
    m: String(d.getUTCMinutes()),
    ss: pad(d.getUTCSeconds(), 2),
    s: String(d.getUTCSeconds()),
    SSS: pad(d.getUTCMilliseconds(), 3),
    S: String(Math.trunc(d.getUTCMilliseconds() / 100)),
    A: String(d.getTime()),
  }
  // Sort by length descending so yyyy is replaced before yy, etc.
  const tokens = Object.keys(replacements).sort((a, b) => b.length - a.length)
  let result = format
  for (const token of tokens) {
    result = result.split(token).join(replacements[token])
  }
  return result
}

/**
 * JMESPath-style JSON filtering — a real subset.
 *
 * Supports:
 *   - Property access: a.b.c
 *   - Wildcards: *.field (map over an array/object and pick field)
 *   - Array indexing: [0], [-1]
 *   - Array slice: [0:3] (limited to start:end, no step)
 *   - Filters: [?field == 'value'] (==, !=, <, >, <=, >=)
 *   - Flatten: [] (flatten one level)
 *   - Pipe: a | b (apply the right expression to the left result)
 *   - Multi-level: a.b[*].c
 *
 * Out of scope: function calls, multi-select, projections, sort, etc.
 * The full JMESPath spec is out of scope; this subset covers the 95%
 * case a workflow author needs for data mapping.
 */
function jmespathEval(data: unknown, expression: string): unknown {
  // Split on pipe (|) at the top level — not inside brackets or quotes.
  const pipeParts = splitTopLevel(expression, '|')
  let result = data
  for (const part of pipeParts) {
    result = jmespathEvalOne(result, part.trim())
  }
  return result
}

function splitTopLevel(str: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let inString = false
  let escaped = false
  let start = 0
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (inString) {
      if (escaped) { escaped = false; continue }
      if (ch === '\\') { escaped = true; continue }
      if (ch === "'") inString = false
      continue
    }
    if (ch === "'") { inString = true; continue }
    if (ch === '[' || ch === '{') depth++
    if (ch === ']' || ch === '}') depth--
    if (ch === sep && depth === 0) {
      parts.push(str.slice(start, i))
      start = i + 1
    }
  }
  parts.push(str.slice(start))
  return parts
}

function jmespathEvalOne(data: unknown, expr: string): unknown {
  if (!expr) return data
  // Parse the expression into segments: identifiers, wildcards, filters, indices.
  // e.g. "a.b[*].c[?d == 'x'][0]" → ['a', 'b', '*', 'c', '?d == \'x\'', '0']
  const segments = parseJmespathSegments(expr)
  let result: unknown = data
  for (const seg of segments) {
    if (result === null || result === undefined) return null
    if (seg === '*') {
      // Wildcard: if array, map; if object, values.
      if (Array.isArray(result)) {
        // The NEXT segment applies to each element; we handle that by
        // consuming the next segment inside the map. But our segment
        // model processes one at a time, so '*' returns the array as-is
        // and the next segment (a property name) maps over it.
        result = result
      } else if (typeof result === 'object') {
        result = Object.values(result as Record<string, unknown>)
      } else {
        return null
      }
      continue
    }
    if (seg === '[]') {
      // Flatten one level.
      if (Array.isArray(result)) {
        const flat: unknown[] = []
        for (const item of result) {
          if (Array.isArray(item)) flat.push(...item)
          else flat.push(item)
        }
        result = flat
      } else {
        return null
      }
      continue
    }
    if (seg.startsWith('?')) {
      // Filter: [?field op 'value']
      if (!Array.isArray(result)) return null
      const filter = parseJmespathFilter(seg.slice(1))
      result = (result as unknown[]).filter(item => filter(item))
      continue
    }
    if (/^-?\d+$/.test(seg) || /^\d*:\d*$/.test(seg)) {
      // Index or slice.
      if (!Array.isArray(result)) return null
      if (seg.includes(':')) {
        const [s, e] = seg.split(':').map(n => n === '' ? undefined : Number(n))
        result = (result as unknown[]).slice(s ?? 0, e ?? (result as unknown[]).length)
      } else {
        const idx = Number(seg)
        const arr = result as unknown[]
        result = idx < 0 ? arr[arr.length + idx] : arr[idx]
      }
      continue
    }
    // Property access — if the previous segment was '*', map; else pick.
    if (Array.isArray(result)) {
      result = (result as unknown[]).map(item =>
        item && typeof item === 'object' ? (item as Record<string, unknown>)[seg] : null,
      )
    } else if (result && typeof result === 'object') {
      result = (result as Record<string, unknown>)[seg]
    } else {
      return null
    }
  }
  return result
}

function parseJmespathSegments(expr: string): string[] {
  const segments: string[] = []
  let i = 0
  while (i < expr.length) {
    // Skip dots.
    while (i < expr.length && expr[i] === '.') i++
    if (i >= expr.length) break
    // Bracket expressions.
    if (expr[i] === '[') {
      let depth = 1
      let inString = false
      let escaped = false
      const start = i + 1
      i++
      while (i < expr.length && depth > 0) {
        const ch = expr[i]
        if (inString) {
          if (escaped) { escaped = false; i++; continue }
          if (ch === '\\') { escaped = true; i++; continue }
          if (ch === "'") inString = false
        } else if (ch === "'") { inString = true }
        else if (ch === '[') depth++
        else if (ch === ']') depth--
        i++
      }
      segments.push(expr.slice(start, i - 1))
      continue
    }
    // Identifier (a-z, A-Z, 0-9, _, -).
    const start = i
    while (i < expr.length && /[A-Za-z0-9_-]/.test(expr[i])) i++
    if (i > start) segments.push(expr.slice(start, i))
    else i++ // skip unexpected char
  }
  return segments
}

function parseJmespathFilter(filter: string): (item: unknown) => boolean {
  // filter looks like: field == 'value' or field > 5 or field != 'x'
  const match = filter.match(/^(\w+)\s*(==|!=|<=|>=|<|>)\s*(.+)$/)
  if (!match) throw new SafeEvalError(`Unsupported jmespath filter: ${filter}`)
  const [, field, op, valueRaw] = match
  let value: unknown
  const v = valueRaw.trim()
  if (v.startsWith("'") && v.endsWith("'")) value = v.slice(1, -1).replace(/\\'/g, "'")
  else if (v.startsWith('"') && v.endsWith('"')) value = v.slice(1, -1)
  else if (/^-?\d+(\.\d+)?$/.test(v)) value = Number(v)
  else if (v === 'true') value = true
  else if (v === 'false') value = false
  else if (v === 'null') value = null
  else value = v
  return (item: unknown) => {
    if (!item || typeof item !== 'object') return false
    const itemValue = (item as Record<string, unknown>)[field]
    switch (op) {
      case '==': return itemValue === value
      case '!=': return itemValue !== value
      case '<': return (itemValue as number) < (value as number)
      case '>': return (itemValue as number) > (value as number)
      case '<=': return (itemValue as number) <= (value as number)
      case '>=': return (itemValue as number) >= (value as number)
      default: return false
    }
  }
}

/**
 * Evaluate an expression against a context. The expression is a
 * restricted-expression string (the same language the `code` node
 * uses); the context is a JSON object whose keys are available
 * inside the expression via the `input` or `$` root identifier
 * (e.g. `input.user.name` or `$.webhook.body`). Helper functions
 * (date, jmespath, etc.) are injected at the TOP level of the input
 * alongside the user's context keys, so they are callable directly
 * as `$.jmespath(data, 'field')` or `input.formatDate(ts, 'yyyy')`.
 *
 * The helpers and context share the same namespace. Collision is
 * possible if the user has a context key with the same name as a
 * helper (e.g. `now`, `jmespath`); in that case the user's context
 * key wins because the helpers are spread first. The route layer
 * documents this and the UI surfaces a warning when a collision is
 * detected.
 */
export function evaluateExpression(
  expression: string,
  context: Record<string, unknown>,
): ExpressionEvalResult {
  const start = Date.now()
  if (typeof expression !== 'string' || !expression) {
    return { ok: false, kind: 'policy', error: 'Expression is required', durationMs: Date.now() - start }
  }
  if (Buffer.byteLength(expression, 'utf8') > MAX_EXPRESSION_BYTES) {
    return { ok: false, kind: 'policy', error: `Expression exceeds the ${MAX_EXPRESSION_BYTES}-byte limit`, durationMs: Date.now() - start }
  }
  let contextBytes: number
  try {
    contextBytes = Buffer.byteLength(JSON.stringify(context), 'utf8')
  } catch {
    return { ok: false, kind: 'policy', error: 'Context is not JSON-serializable', durationMs: Date.now() - start }
  }
  if (contextBytes > MAX_CONTEXT_BYTES) {
    return { ok: false, kind: 'policy', error: `Context exceeds the ${MAX_CONTEXT_BYTES}-byte limit`, durationMs: Date.now() - start }
  }
  // Inject helpers at the top level of the input, alongside the user's
  // context keys. The user's context keys take precedence (spread last)
  // so a context key named `now` or `jmespath` shadows the helper — the
  // route layer warns about collisions but does not block them.
  const helpers = buildExpressionHelpers()
  const input = { ...helpers, ...context }
  try {
    const result = safeEval(expression, input)
    // Bound the result size. `undefined` and functions are not
    // JSON-serializable — `JSON.stringify(undefined)` returns the
    // value `undefined` (not a string), so we handle that case
    // explicitly rather than crashing in Buffer.byteLength.
    let resultBytes: number
    try {
      const serialized = JSON.stringify(result)
      resultBytes = typeof serialized === 'string' ? Buffer.byteLength(serialized, 'utf8') : 0
    } catch {
      return { ok: false, kind: 'policy', error: 'Result is not JSON-serializable', durationMs: Date.now() - start }
    }
    if (resultBytes > MAX_RESULT_BYTES) {
      return { ok: false, kind: 'policy', error: `Result exceeds the ${MAX_RESULT_BYTES}-byte limit`, durationMs: Date.now() - start }
    }
    return { ok: true, result, durationMs: Date.now() - start }
  } catch (e) {
    const kind: ExpressionEvalResult['kind'] = e instanceof SafeEvalError ? 'syntax' : 'runtime'
    return { ok: false, kind, error: e instanceof Error ? e.message : 'Evaluation failed', durationMs: Date.now() - start }
  }
}
