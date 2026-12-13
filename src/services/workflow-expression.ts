/**
 * Safe inline expressions for {{ ... }} placeholders.
 *
 * Supports paths (resolved by the caller's lookup), quoted strings, numbers,
 * + - * / arithmetic, parentheses, and a fixed set of built-in functions.
 * It never evaluates code: there is no eval, no Function constructor and no
 * property access beyond the caller's path lookup.
 */

const MAX_EXPRESSION_LENGTH = 2000
const MAX_CALL_ARGS = 16
const MAX_LIST_LENGTH = 10_000

type Lookup = (path: string) => unknown

type Token =
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'word'; value: string }
  | { kind: 'op'; value: '(' | ')' | ',' | '+' | '-' | '*' | '/' }

export class ExpressionError extends Error {}

/** True when the placeholder is a plain path, which keeps the original lookup behaviour. */
export function isPlainPlaceholderPath(expression: string): boolean {
  return !/[()"',+*/]/.test(expression) && !/\s-\s/.test(expression)
}

function tokenize(source: string): Token[] {
  if (source.length > MAX_EXPRESSION_LENGTH) throw new ExpressionError('expression too long')
  const tokens: Token[] = []
  let at = 0
  while (at < source.length) {
    const ch = source[at]
    if (/\s/.test(ch)) { at++; continue }
    if (ch === '"' || ch === "'") {
      const end = source.indexOf(ch, at + 1)
      if (end === -1) throw new ExpressionError('unterminated string')
      tokens.push({ kind: 'string', value: source.slice(at + 1, end) })
      at = end + 1
      continue
    }
    if ('(),+-*/'.includes(ch)) {
      // A '-' directly followed by a word character belongs to that word (node ids such as my-step).
      if (ch === '-' && at + 1 < source.length && !/\s/.test(source[at + 1]) && tokens.length > 0 && tokens[tokens.length - 1].kind !== 'op') {
        // Treat as part of a word when it is glued to the previous token.
      } else {
        tokens.push({ kind: 'op', value: ch as '(' | ')' | ',' | '+' | '-' | '*' | '/' })
        at++
        continue
      }
    }
    // A word: a path, a function name, or a number. Brackets with quoted keys are read whole.
    let end = at
    while (end < source.length) {
      const c = source[end]
      if (c === '[') {
        const close = source.indexOf(']', end)
        if (close === -1) throw new ExpressionError('unclosed bracket')
        end = close + 1
        continue
      }
      if (/[\s(),"'+*/]/.test(c)) break
      if (c === '-' && end + 1 < source.length && /\s/.test(source[end + 1])) break
      end++
    }
    const word = source.slice(at, end)
    if (word.length === 0) throw new ExpressionError('unexpected character')
    if (/^\d+(\.\d+)?$/.test(word)) tokens.push({ kind: 'number', value: Number(word) })
    else tokens.push({ kind: 'word', value: word })
    at = end
  }
  return tokens
}

const FUNCTIONS: Record<string, (args: unknown[]) => unknown> = {
  // String
  lower: ([s]) => text(s).toLowerCase(),
  upper: ([s]) => text(s).toUpperCase(),
  trim: ([s]) => text(s).trim(),
  replace: ([s, search, replacement]) => text(s).split(text(search)).join(text(replacement)),
  split: ([s, sep]) => text(s).split(text(sep)).slice(0, MAX_LIST_LENGTH),
  substring: ([s, start, end]) => text(s).substring(integer(start), end === undefined ? undefined : integer(end)),
  concat: args => args.map(text).join(''),
  // Math
  round: ([n, decimals]) => {
    const factor = 10 ** integer(decimals ?? 0)
    return Math.round(number(n) * factor) / factor
  },
  floor: ([n]) => Math.floor(number(n)),
  ceil: ([n]) => Math.ceil(number(n)),
  abs: ([n]) => Math.abs(number(n)),
  add: ([a, b]) => number(a) + number(b),
  subtract: ([a, b]) => number(a) - number(b),
  multiply: ([a, b]) => number(a) * number(b),
  divide: ([a, b]) => {
    const divisor = number(b)
    if (divisor === 0) throw new ExpressionError('division by zero')
    return number(a) / divisor
  },
  min: args => Math.min(...numbers(args)),
  max: args => Math.max(...numbers(args)),
  sum: ([list]) => numbers(Array.isArray(list) ? list : [list]).reduce((total, n) => total + n, 0),
  // Date (UTC)
  now: () => new Date().toISOString(),
  formatDate: ([date, format]) => formatDate(toDate(date), text(format ?? 'YYYY-MM-DD')),
  addDays: ([date, days]) => new Date(toDate(date).getTime() + number(days) * 86_400_000).toISOString(),
  diffDays: ([a, b]) => (toDate(a).getTime() - toDate(b).getTime()) / 86_400_000,
  // Logic and lists
  if: ([condition, whenTrue, whenFalse]) => (truthy(condition) ? whenTrue : whenFalse),
  coalesce: args => args.find(value => value !== undefined && value !== null && value !== ''),
  length: ([value]) => (Array.isArray(value) ? value.length : text(value).length),
  join: ([list, sep]) => (Array.isArray(list) ? list.map(text).join(sep === undefined ? ',' : text(sep)) : text(list)),
  first: ([list]) => (Array.isArray(list) ? list[0] : undefined),
  last: ([list]) => (Array.isArray(list) ? list[list.length - 1] : undefined),
}

function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value) ?? ''
}

function number(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) throw new ExpressionError('not a number')
  return n
}

function integer(value: unknown): number {
  return Math.trunc(number(value))
}

function numbers(values: unknown[]): number[] {
  return values.slice(0, MAX_LIST_LENGTH).map(number)
}

function truthy(value: unknown): boolean {
  if (value === 'false' || value === '0') return false
  return Boolean(value) && !(Array.isArray(value) && value.length === 0)
}

function toDate(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(typeof value === 'number' ? value : text(value))
  if (Number.isNaN(date.getTime())) throw new ExpressionError('invalid date')
  return date
}

function formatDate(date: Date, format: string): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  const parts: Record<string, string> = {
    YYYY: pad(date.getUTCFullYear(), 4),
    MM: pad(date.getUTCMonth() + 1),
    DD: pad(date.getUTCDate()),
    HH: pad(date.getUTCHours()),
    mm: pad(date.getUTCMinutes()),
    ss: pad(date.getUTCSeconds()),
  }
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, token => parts[token])
}

class Parser {
  private at = 0
  constructor(private readonly tokens: Token[], private readonly lookup: Lookup) {}

  parse(): unknown {
    const value = this.additive()
    if (this.at !== this.tokens.length) throw new ExpressionError('unexpected token')
    return value
  }

  private peek(): Token | undefined { return this.tokens[this.at] }

  private isOp(value: string): boolean {
    const token = this.peek()
    return token?.kind === 'op' && token.value === value
  }

  private additive(): unknown {
    let left = this.multiplicative()
    while (this.isOp('+') || this.isOp('-')) {
      const op = (this.tokens[this.at++] as { value: string }).value
      const right = this.multiplicative()
      left = op === '+' ? (typeof left === 'string' || typeof right === 'string' ? text(left) + text(right) : number(left) + number(right)) : number(left) - number(right)
    }
    return left
  }

  private multiplicative(): unknown {
    let left = this.primary()
    while (this.isOp('*') || this.isOp('/')) {
      const op = (this.tokens[this.at++] as { value: string }).value
      const right = this.primary()
      if (op === '*') left = number(left) * number(right)
      else {
        const divisor = number(right)
        if (divisor === 0) throw new ExpressionError('division by zero')
        left = number(left) / divisor
      }
    }
    return left
  }

  private primary(): unknown {
    const token = this.tokens[this.at++]
    if (!token) throw new ExpressionError('unexpected end')
    if (token.kind === 'number' || token.kind === 'string') return token.value
    if (token.kind === 'op' && token.value === '(') {
      const value = this.additive()
      if (!this.isOp(')')) throw new ExpressionError('missing )')
      this.at++
      return value
    }
    if (token.kind === 'word') {
      if (this.isOp('(')) return this.call(token.value)
      return this.lookup(token.value)
    }
    throw new ExpressionError('unexpected token')
  }

  private call(name: string): unknown {
    const fn = Object.prototype.hasOwnProperty.call(FUNCTIONS, name) ? FUNCTIONS[name] : undefined
    if (!fn) throw new ExpressionError(`unknown function ${name}`)
    this.at++ // (
    const args: unknown[] = []
    if (!this.isOp(')')) {
      for (;;) {
        if (args.length >= MAX_CALL_ARGS) throw new ExpressionError('too many arguments')
        args.push(this.additive())
        if (this.isOp(',')) { this.at++; continue }
        break
      }
    }
    if (!this.isOp(')')) throw new ExpressionError('missing )')
    this.at++
    return fn(args)
  }
}

/** Evaluate one placeholder expression. Throws ExpressionError on anything it does not understand. */
export function evaluateWorkflowExpression(source: string, lookup: Lookup): unknown {
  return new Parser(tokenize(source.trim()), lookup).parse()
}
