// ═══════════════════════════════════════════════════════════════════════════
// Safe Expression Evaluator for FlowPilot Code & Condition Nodes
// ═══════════════════════════════════════════════════════════════════════════
// NO eval(), NO new Function(), NO dynamic code execution.
// Proper tokenizer + recursive-descent parser+evaluator.
// Supports: property access, array indexing, [∗].prop sugar,
//   whitelisted String/Array/Number methods, arrow functions for
//   array callbacks, arithmetic/comparison/logical/nullish (??)/ternary operators,
//   JSON, Math, Object.keys/values/entries, type utilities.
// ═══════════════════════════════════════════════════════════════════════════

// ─── Error ────────────────────────────────────────────────────────────────

export class SafeEvalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SafeEvalError'
  }
}

// ─── Token ────────────────────────────────────────────────────────────────

interface Token {
  type: 'num' | 'str' | 'bool' | 'null' | 'undef' | 'ident' | 'op' | 'punct' | 'eof'
  value: string
}

// ─── Constants ────────────────────────────────────────────────────────────

const BLOCKED_PROPS = new Set([
  '__proto__', '__defineGetter__', '__defineSetter__',
  'constructor', 'prototype',
])

const SAFE_STRING_PROPS = new Set(['length'])
const SAFE_STRING_METHODS = new Set([
  'toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd',
  'slice', 'substring', 'includes', 'startsWith', 'endsWith',
  'indexOf', 'lastIndexOf', 'split', 'replace', 'replaceAll',
  'repeat', 'padStart', 'padEnd', 'charAt', 'charCodeAt',
  'concat', 'match', 'search', 'toString', 'valueOf',
  'toLocaleUpperCase', 'toLocaleLowerCase', 'normalize', 'at',
])

const SAFE_ARRAY_PROPS = new Set(['length'])
const SAFE_ARRAY_METHODS = new Set([
  'map', 'filter', 'find', 'findIndex', 'flat', 'flatMap',
  'reduce', 'reduceRight', 'some', 'every', 'includes',
  'indexOf', 'lastIndexOf', 'join', 'reverse', 'slice',
  'sort', 'concat', 'push', 'pop', 'shift', 'unshift',
  'splice', 'fill', 'entries', 'keys', 'values', 'at',
  'toString', 'findLast', 'findLastIndex',
])

const SAFE_NUMBER_METHODS = new Set([
  'toFixed', 'toPrecision', 'toExponential', 'toString', 'valueOf',
])

const ARROW_CAPABLE_METHODS = new Set([
  'map', 'filter', 'find', 'findIndex', 'flatMap',
  'some', 'every', 'reduce', 'reduceRight', 'sort',
  'findLast', 'findLastIndex',
])

/** Identifiers that are NOT valid arrow-function parameter names. */
const RESERVED_IDENTS = new Set([
  'input', '$', 'JSON', 'Math', 'String', 'Number', 'Boolean',
  'Array', 'Object', 'Date', 'typeof', 'parseInt', 'parseFloat',
  'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'true', 'false', 'null', 'undefined',
])

const MAX_CODE_LENGTH = 5000
const MAX_DEPTH = 10
const MAX_ARRAY_SIZE = 50_000
const MAX_CALLBACK_ITERATIONS = 10_000
const MAX_EVALUATION_STEPS = 100_000
// Wall-clock cap for one evaluation. Step and size limits do not bound native
// work done inside one call: String.match()/search() compile their string
// argument as a regular expression, and a backtracking pattern can burn
// hundreds of milliseconds per call. Chained inside map(), that blocked the
// whole worker process (no timers, heartbeats or node timeouts could run).
// The deadline is checked on every evaluation step and before every method
// call, so a runaway expression stops after at most one regex call.
const MAX_EVALUATION_MS = 2_000
const MAX_STRING_LENGTH = 1_000_000

// ─── Tokenizer ─────────────────────────────────────────────────────────────

function tokenize(code: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const len = code.length

  while (i < len) {
    const ch = code[i]

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue }

    // ── Number ──
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && code[i + 1] >= '0' && code[i + 1] <= '9')) {
      const start = i
      while (i < len && code[i] >= '0' && code[i] <= '9') i++
      if (i < len && code[i] === '.' && i + 1 < len && code[i + 1] >= '0' && code[i + 1] <= '9') {
        i++
        while (i < len && code[i] >= '0' && code[i] <= '9') i++
      }
      if (i < len && (code[i] === 'e' || code[i] === 'E')) {
        i++
        if (i < len && (code[i] === '+' || code[i] === '-')) i++
        while (i < len && code[i] >= '0' && code[i] <= '9') i++
      }
      tokens.push({ type: 'num', value: code.slice(start, i) })
      continue
    }

    // ── String ──
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      const parts: string[] = []
      while (i < len && code[i] !== quote) {
        if (code[i] === '\\') {
          i++
          if (i >= len) throw new SafeEvalError('Unterminated string escape')
          const esc = code[i]
          switch (esc) {
            case 'n':  parts.push('\n'); break
            case 't':  parts.push('\t'); break
            case 'r':  parts.push('\r'); break
            case '\\': parts.push('\\'); break
            case "'":  parts.push("'"); break
            case '"':  parts.push('"'); break
            case 'u': {
              if (i + 4 >= len) throw new SafeEvalError('Invalid unicode escape')
              const hex = code.slice(i + 1, i + 5)
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new SafeEvalError('Invalid unicode escape')
              parts.push(String.fromCharCode(parseInt(hex, 16)))
              i += 4
              break
            }
            case 'x': {
              if (i + 2 >= len) throw new SafeEvalError('Invalid hex escape')
              const hx = code.slice(i + 1, i + 3)
              if (!/^[0-9a-fA-F]{2}$/.test(hx)) throw new SafeEvalError('Invalid hex escape')
              parts.push(String.fromCharCode(parseInt(hx, 16)))
              i += 2
              break
            }
            default: parts.push(esc)
          }
          i++
        } else {
          parts.push(code[i])
          i++
        }
      }
      if (i >= len) throw new SafeEvalError('Unterminated string')
      i++ // closing quote
      tokens.push({ type: 'str', value: parts.join('') })
      continue
    }

    // ── Identifier / keyword ──
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$') {
      const start = i
      while (i < len && (
        (code[i] >= 'a' && code[i] <= 'z') ||
        (code[i] >= 'A' && code[i] <= 'Z') ||
        (code[i] >= '0' && code[i] <= '9') ||
        code[i] === '_' || code[i] === '$'
      )) i++
      const word = code.slice(start, i)
      if (word === 'true' || word === 'false')      tokens.push({ type: 'bool', value: word })
      else if (word === 'null')                   tokens.push({ type: 'null', value: 'null' })
      else if (word === 'undefined')              tokens.push({ type: 'undef', value: 'undefined' })
      else                                        tokens.push({ type: 'ident', value: word })
      continue
    }

    // ── Multi-char operators (longest match) ──
    if (i + 2 < len) {
      const three = code.slice(i, i + 3)
      if (three === '===' || three === '!==') {
        tokens.push({ type: 'op', value: three }); i += 3; continue
      }
    }
    if (i + 1 < len) {
      const two = code.slice(i, i + 2)
      if (
        two === '==' || two === '!=' || two === '<=' || two === '>=' ||
        two === '&&' || two === '||' || two === '**' || two === '??'
      ) {
        tokens.push({ type: 'op', value: two }); i += 2; continue
      }
      if (two === '=>') {
        tokens.push({ type: 'punct', value: '=>' }); i += 2; continue
      }
    }

    // ── Single-char operators ──
    if ('+-*/%<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch }); i++; continue
    }

    // ── Punctuation ──
    if ('()[]{},.?:'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch }); i++; continue
    }

    throw new SafeEvalError(`Unexpected character: ${JSON.stringify(ch)}`)
  }

  tokens.push({ type: 'eof', value: '' })
  return tokens
}

// ─── Safe Evaluator ────────────────────────────────────────────────────────

class SafeEvaluator {
  private tokens: Token[]
  private pos = 0
  private readonly rootInput: unknown
  private locals: Record<string, unknown> = {}
  private readonly maxDepth: number
  private depth = 0
  private readonly budget: { remaining: number; deadline: number }

  constructor(tokens: Token[], input: unknown, maxDepth = MAX_DEPTH, budget?: { remaining: number; deadline: number }) {
    this.tokens = tokens
    this.rootInput = input
    this.maxDepth = maxDepth
    this.budget = budget || { remaining: MAX_EVALUATION_STEPS, deadline: Date.now() + MAX_EVALUATION_MS }
  }

  // ── Public ──────────────────────────────────────────

  evaluate(): unknown {
    this.consumeStep()
    if (this.tokens.length <= 1) return undefined  // only EOF
    this.incDepth()
    const result = this.expression()
    return result
  }

  // ── Execution budget / depth guards ─────────────────

  private consumeStep(): void {
    if (--this.budget.remaining < 0) {
      throw new SafeEvalError('Expression evaluation exceeds the maximum execution budget')
    }
    this.checkDeadline()
  }

  private checkDeadline(): void {
    if (Date.now() > this.budget.deadline) {
      throw new SafeEvalError('Expression evaluation exceeded the maximum execution time')
    }
  }

  private incDepth(): void {
    if (++this.depth > this.maxDepth) {
      throw new SafeEvalError('Expression nesting exceeds maximum depth')
    }
  }

  // ── Token helpers ──────────────────────────────────

  public peek(): Token {
    return this.tokens[this.pos] ?? { type: 'eof', value: '' }
  }

  private advance(): Token {
    const tok = this.tokens[this.pos]
    this.pos++
    return tok
  }

  private expect(type: Token['type'], value?: string): Token {
    const tok = this.peek()
    if (tok.type !== type || (value !== undefined && tok.value !== value)) {
      throw new SafeEvalError(`Expected ${value ?? type}, got "${tok.value || tok.type}"`)
    }
    return this.advance()
  }

  private matchOp(v: string): Token | undefined {
 const t = this.peek()
    if (t.type === 'op' && t.value === v) return this.advance()
    return undefined
  }

  private matchPunct(v: string): Token | undefined {
    const t = this.peek()
    if (t.type === 'punct' && t.value === v) return this.advance()
    return undefined
  }

  public atEnd(): boolean {
    return this.peek().type === 'eof'
  }

  // ── Precedence-climbing expression parsing ─────────

  private expression(): unknown  { return this.ternary() }

  private ternary(): unknown {
    const result = this.nullish()
    if (this.matchPunct('?')) {
      const consequent = this.expression()
      this.expect('punct', ':')
      const alternate = this.ternary()
      return result ? consequent : alternate
    }
    return result
  }

  /** `a ?? b`: b only when a is null or undefined (unlike `||`, 0, '' and false are kept). */
  private nullish(): unknown {
    let left = this.logicalOr()
    // Same rule as `||`: the right side is always parsed so its tokens are consumed.
    while (this.matchOp('??')) { const right = this.logicalOr(); left = left ?? right }
    return left
  }

  private logicalOr(): unknown {
    let left = this.logicalAnd()
    // The right side is always parsed (this evaluator interprets while it parses), then combined.
    // `left || this.logicalAnd()` would skip the parse when `left` is truthy and leave its tokens unread.
    while (this.matchOp('||')) { const right = this.logicalAnd(); left = left || right }
    return left
  }

  private logicalAnd(): unknown {
    let left = this.equality()
    while (this.matchOp('&&')) { const right = this.equality(); left = left && right }
    return left
  }

  private equality(): unknown {
    let left = this.comparison()
    while (true) {
      if (this.matchOp('==='))       { left = left === this.comparison() }
      else if (this.matchOp('!=='))  { left = left !== this.comparison() }
      else if (this.matchOp('=='))   { left = left == this.comparison() }
      else if (this.matchOp('!='))   { left = left != this.comparison() }
      else break
    }
    return left
  }

  private comparison(): unknown {
    let left = this.addition()
    while (true) {
      if (this.matchOp('<=')) {
        const right = this.addition()
        left = (typeof left === 'string' && typeof right === 'string')
          ? left <= right
          : Number(left) <= Number(right)
      } else if (this.matchOp('>=')) {
        const right = this.addition()
        left = (typeof left === 'string' && typeof right === 'string')
          ? left >= right
          : Number(left) >= Number(right)
      } else if (this.matchOp('<')) {
        const right = this.addition()
        left = (typeof left === 'string' && typeof right === 'string')
          ? left < right
          : Number(left) < Number(right)
      } else if (this.matchOp('>')) {
        const right = this.addition()
        left = (typeof left === 'string' && typeof right === 'string')
          ? left > right
          : Number(left) > Number(right)
      } else break
    }
    return left
  }

  private addition(): unknown {
    let left = this.multiplication()
    while (true) {
      if (this.matchOp('+')) {
        const right = this.multiplication()
        left = typeof left === 'string' || typeof right === 'string'
          ? String(left) + String(right)
          : Number(left) + Number(right)
      } else if (this.matchOp('-')) {
        left = Number(left) - Number(this.multiplication())
      } else break
    }
    return left
  }

  private multiplication(): unknown {
    let left = this.exponentiation()
    while (true) {
      if (this.matchOp('*')) {
        left = Number(left) * Number(this.exponentiation())
      } else if (this.matchOp('/')) {
        const right = Number(this.exponentiation())
        if (right === 0) throw new SafeEvalError('Division by zero')
        left = Number(left) / right
      } else if (this.matchOp('%')) {
        left = Number(left) % Number(this.exponentiation())
      } else break
    }
    return left
  }

  private exponentiation(): unknown {
    let base = this.unary()
    if (this.matchOp('**')) {
      const exp = this.exponentiation() // right-associative
      base = Math.pow(Number(base), Number(exp))
    }
    return base
  }

  private unary(): unknown {
    if (this.matchOp('!'))   return !this.unary()
    if (this.matchOp('-'))   return -Number(this.unary())
    if (this.matchOp('+'))   return +Number(this.unary())
    // typeof
    if (this.peek().type === 'ident' && this.peek().value === 'typeof') {
      this.advance()
      return typeof this.unary()
    }
    return this.postfix()
  }

  // ── Postfix: .prop, [idx], (call) ───────────────────

  private postfix(): unknown {
    let current = this.primary()

    while (true) {
 // ── .prop or .method() ──
      if (this.matchPunct('.')) {
        if (this.peek().type !== 'ident') {
          throw new SafeEvalError('Expected property name after "."')
        }
        const prop = this.advance().value

        if (this.peek().value === '(' && this.isMethodCallAllowed(current, prop)) {
          this.advance() // consume (
          const args = this.parseArguments(prop)
          this.expect('punct', ')')
          current = this.callSafeMethod(current, prop, args)
        } else {
          current = this.getSafeProperty(current, prop)
        }
        continue
      }

      // ── [idx] or [*].prop ──
      if (this.peek().value === '[') {
        this.advance() // consume [

        // [*] wildcard
        if (this.peek().value === '*' && this.tokens[this.pos + 1]?.value === ']') {
          this.advance() // consume *
          this.expect('punct', ']')
          if (!Array.isArray(current)) {
            throw new SafeEvalError('Cannot use [*] on non-array')
          }
          // Implicit .prop sugar: arr[*].name  ≡  arr.map(x => x.name)
          if (this.peek().value === '.') {
            this.advance() // consume .
            const prop = this.expect('ident').value
            current = current.map(item => this.getSafeProperty(item, prop))
          }
          // If no .prop follows, keep the array as-is (trailing [*] is a no-op)
          continue
        }

        const index = this.expression()
        this.expect('punct', ']')

        if (Array.isArray(current) && typeof index === 'number') {
          current = current[index]
        } else if (typeof index === 'string' && current != null && typeof current === 'object') {
          // Computed string access must obey the same property allowlist as
          // dot access — otherwise obj['__proto__'] (including unicode-escaped
          // spellings, which the tokenizer decodes) escapes the sandbox.
          current = this.getSafeProperty(current, index)
        } else if (typeof current === 'string' && typeof index === 'number') {
          current = current[index] ?? undefined
        } else {
          current = undefined
        }
        continue
      }

      // ── Direct function call (for globals like parseInt, String, etc.) ──
      if (this.peek().value === '(' && typeof current === 'function') {
        this.advance() // consume (
        const args = this.parseArguments()
        this.expect('punct', ')')
        current = current(...args)
        continue
      }

      break
    }

    return current
  }

  // ── Primary: literals, identifiers, grouping ─────────

  private primary(): unknown {
    const tok = this.peek()

    switch (tok.type) {
      case 'num':  this.advance(); return Number(tok.value)
      case 'str':  this.advance(); return tok.value
      case 'bool': this.advance(); return tok.value === 'true'
      case 'null': this.advance(); return null
      case 'undef': this.advance(); return undefined

      case 'punct': {
        if (tok.value === '(') {
          this.advance()
          const result = this.expression()
          this.expect('punct', ')')
          return result
        }
        if (tok.value === '[') return this.parseArrayLiteral()
        if (tok.value === '{') return this.parseObjectLiteral()
        break
      }

      case 'ident':
        return this.resolveIdentifier()
    }

    throw new SafeEvalError(`Unexpected token: "${tok.value || tok.type}"`)
  }

  private parseArrayLiteral(): unknown[] {
    this.expect('punct', '[')
    const elements: unknown[] = []
    if (this.peek().value !== ']') {
      elements.push(this.expression())
      while (this.matchPunct(',')) {
        if (this.peek().value === ']') break // trailing comma
        elements.push(this.expression())
      }
    }
    this.expect('punct', ']')
    return elements
  }

  private parseObjectLiteral(): Record<string, unknown> {
    this.expect('punct', '{')
    const obj: Record<string, unknown> = {}
    if (this.peek().value !== '}') {
      const [k, v] = this.parseObjEntry()
      obj[k] = v
      while (this.matchPunct(',')) {
        if (this.peek().value === '}') break
        const [k2, v2] = this.parseObjEntry()
        obj[k2] = v2
      }
    }
    this.expect('punct', '}')
    return obj
  }

  private parseObjEntry(): [string, unknown] {
 const t = this.peek()
    if (t.type === 'str' || t.type === 'ident') {
      const key = this.advance().value
      this.expect('punct', ':')
      return [key, this.expression()]
    }
    throw new SafeEvalError('Expected property name in object literal')
  }

  // ── Identifier resolution ───────────────────────────

  private resolveIdentifier(): unknown {
    const name = this.advance().value

    // 1) Arrow-function local scope
    if (name in this.locals) return this.locals[name]

    // 2) Root input reference
    if (name === 'input' || name === '$') return this.rootInput

    // 3) Global safe utilities
    return this.resolveGlobal(name)
  }

  private resolveGlobal(name: string): unknown {
    switch (name) {
      case 'JSON': return {
        stringify: (v: unknown, r?: unknown, s?: unknown) =>
          JSON.stringify(v, r as ((key: string, value: unknown) => unknown) | undefined, s as string | number),
        parse: (s: string) => {
          if (typeof s !== 'string') throw new SafeEvalError('JSON.parse requires a string')
          return JSON.parse(s)
        },
      }
      case 'Math': return Math
      case 'String': return (v: unknown) => String(v)
      case 'Number': return (v: unknown) => Number(v)
      case 'Boolean': return (v: unknown) => Boolean(v)
      case 'Array': return { isArray: Array.isArray }
      case 'Object': return {
        keys:   (v: unknown) => (v != null && typeof v === 'object' ? Object.keys(v) : []),
        values: (v: unknown) => (v != null && typeof v === 'object' ? Object.values(v) : []),
        entries:(v: unknown) => (v != null && typeof v === 'object' ? Object.entries(v) : []),
      }
      case 'Date': return {
        now:      () => new Date().toISOString(),
        ISOString: (d?: string) => new Date(d ?? Date.now()).toISOString(),
      }
      case 'parseInt':           return (s: unknown, r?: unknown) => parseInt(String(s), r as number | undefined)
      case 'parseFloat':         return (s: unknown) => parseFloat(String(s))
      case 'isNaN':             return (v: unknown) => Number.isNaN(v)
      case 'isFinite':          return (v: unknown) => Number.isFinite(v)
      case 'encodeURIComponent': return (v: unknown) => encodeURIComponent(String(v))
      case 'decodeURIComponent': return (v: unknown) => decodeURIComponent(String(v))
      case 'encodeURI':         return (v: unknown) => encodeURI(String(v))
      case 'decodeURI':         return (v: unknown) => decodeURI(String(v))
      default:
        throw new SafeEvalError(`Unknown identifier: "${name}"`)
    }
  }

  // ── Method call argument parsing ────────────────────

  private parseArguments(callerMethod?: string): unknown[] {
    const args: unknown[] = []
    if (this.peek().value === ')') return args

    args.push(this.parseArgument(callerMethod))
    while (this.matchPunct(',')) {
      args.push(this.parseArgument(callerMethod))
    }
    return args
  }

  private parseArgument(callerMethod?: string): unknown {
 if (callerMethod && ARROW_CAPABLE_METHODS.has(callerMethod)) {
      const fn = this.tryParseArrowFunction()
      if (fn) return fn
    }
    return this.expression()
  }

  /**
   * Try to parse an arrow function: `x => expr` or `(x, y) => expr`.
   * Returns null if the current tokens don't look like an arrow function.
   */
  private tryParseArrowFunction(): ((...a: unknown[]) => unknown) | null {
    const saved = this.pos
    const params: string[] = []

    // ── Case 1: ident => expr ──
    if (this.peek().type === 'ident' && !RESERVED_IDENTS.has(this.peek().value)) {
      params.push(this.advance().value)
      if (!this.matchPunct('=>')) { this.pos = saved; return null }
    }
    // ── Case 2: (ident, ...) => expr ──
    else if (this.peek().value === '(') {
      this.advance() // consume (
      if (this.peek().value === ')') { this.pos = saved; return null }
      if (this.peek().type !== 'ident' || RESERVED_IDENTS.has(this.peek().value)) {
        this.pos = saved; return null
      }
      params.push(this.advance().value)
      while (this.matchPunct(',')) {
        if (this.peek().type !== 'ident' || RESERVED_IDENTS.has(this.peek().value)) {
          this.pos = saved; return null
        }
        params.push(this.advance().value)
      }
      if (!this.matchPunct(')')) { this.pos = saved; return null }
      if (!this.matchPunct('=>')) { this.pos = saved; return null }
    } else {
      return null
    }

    // ── Scan body tokens (until , or ) at bracket-depth 0) ──
    const bodyStart = this.pos
    let bracketDepth = 0
    while (this.pos < this.tokens.length) {
      const tok = this.tokens[this.pos]
      if (tok.value === '(' || tok.value === '[' || tok.value === '{') { bracketDepth++; this.pos++; continue }
      if (tok.value === ')' || tok.value === ']' || tok.value === '}') {
        if (bracketDepth === 0) break
        bracketDepth--
        this.pos++
        continue
      }
      if (tok.value === ',' && bracketDepth === 0) break
      this.pos++
    }
    const bodyEnd = this.pos
    const bodyTokens = this.tokens.slice(bodyStart, bodyEnd)

    if (bodyTokens.length === 0 || bodyTokens[0].type === 'eof') {
      throw new SafeEvalError('Arrow function body cannot be empty')
    }

    // ── Capture closure context ──
    const capturedInput = this.rootInput
    const capturedLocals = { ...this.locals }
    const remainingDepth = this.maxDepth - this.depth

    return (...argValues: unknown[]) => {
      if (remainingDepth <= 0) throw new SafeEvalError('Arrow function nesting limit exceeded')
      const ev = new SafeEvaluator(bodyTokens, capturedInput, remainingDepth, this.budget)
      ev.locals = { ...capturedLocals }
      for (let i = 0; i < params.length; i++) ev.locals[params[i]] = argValues[i]
      return ev.evaluate()
    }
  }

  // ── Safe property access ────────────────────────────

  private getSafeProperty(obj: unknown, prop: string): unknown {
    if (BLOCKED_PROPS.has(prop)) {
      throw new SafeEvalError(`Forbidden property: "${prop}"`)
    }
    if (obj == null) return undefined

    if (typeof obj === 'string') {
      if (SAFE_STRING_PROPS.has(prop) || SAFE_STRING_METHODS.has(prop)) {
        return (obj as string)[prop as keyof string]
      }
      throw new SafeEvalError(`String."${prop}" is not available`)
    }

    if (Array.isArray(obj)) {
      if (SAFE_ARRAY_PROPS.has(prop) || SAFE_ARRAY_METHODS.has(prop)) {
        return (obj as unknown[])[prop as keyof unknown[]]
      }
      throw new SafeEvalError(`Array."${prop}" is not available`)
    }

    if (typeof obj === 'number') {
      // Numbers have no useful non-function properties; method calls go through callSafeMethod
      throw new SafeEvalError(`Number."${prop}" is not available (use method call .${prop}())`)
    }

    if (typeof obj === 'boolean') {
      throw new SafeEvalError(`Boolean properties are not available`)
    }

    // Plain objects from input data — allow all property access (except blocked)
    if (typeof obj === 'object') {
      return (obj as Record<string, unknown>)[prop]
    }

    return undefined
  }

  // ── Method-call permission check ────────────────────

  private isMethodCallAllowed(obj: unknown, method: string): boolean {
    if (BLOCKED_PROPS.has(method)) return false
    if (typeof obj === 'string')  return SAFE_STRING_METHODS.has(method)
    if (Array.isArray(obj))      return SAFE_ARRAY_METHODS.has(method)
    if (typeof obj === 'number')  return SAFE_NUMBER_METHODS.has(method)
    return false
  }

  // ── Safe method invocation ──────────────────────────

  private callSafeMethod(obj: unknown, method: string, args: unknown[]): unknown {
    if (BLOCKED_PROPS.has(method)) {
      throw new SafeEvalError(`Forbidden method: "${method}"`)
    }
    if (obj == null) {
      throw new SafeEvalError(`Cannot call .${method}() on ${obj === null ? 'null' : 'undefined'}`)
    }

    // Whitelist enforcement
    if (typeof obj === 'string') {
      if (!SAFE_STRING_METHODS.has(method)) throw new SafeEvalError(`String."${method}"() is not available`)
    } else if (Array.isArray(obj)) {
      if (!SAFE_ARRAY_METHODS.has(method)) throw new SafeEvalError(`Array."${method}"() is not available`)
    } else if (typeof obj === 'number') {
      if (!SAFE_NUMBER_METHODS.has(method)) throw new SafeEvalError(`Number."${method}"() is not available`)
    } else {
      throw new SafeEvalError(`.${method}() is not available on ${typeof obj}`)
    }

    const fn = (obj as unknown as Record<string, unknown>)[method]
    if (typeof fn !== 'function') {
      throw new SafeEvalError(`"${method}" is not a function`)
    }

    if (Array.isArray(obj) && ARROW_CAPABLE_METHODS.has(method)) {
      const callback = args[0]
      if (typeof callback !== 'function') throw new SafeEvalError(`${method}() requires a callback`)
      if (obj.length > MAX_CALLBACK_ITERATIONS) {
        throw new SafeEvalError(`${method}() exceeds the maximum callback iteration limit`)
      }
      const source = obj as unknown[]
      if (method === 'map') {
        const out: unknown[] = new Array(source.length)
        for (let i = 0; i < source.length; i++) out[i] = callback(source[i], i, source)
        return out
      }
      if (method === 'filter') {
        const out: unknown[] = []
        for (let i = 0; i < source.length; i++) if (callback(source[i], i, source)) out.push(source[i])
        return out
      }
      if (method === 'find' || method === 'findIndex' || method === 'findLast' || method === 'findLastIndex') {
        const reverse = method.startsWith('findLast')
        const indexMode = method.endsWith('Index')
        for (let i = reverse ? source.length - 1 : 0; reverse ? i >= 0 : i < source.length; i += reverse ? -1 : 1) {
          if (callback(source[i], i, source)) return indexMode ? i : source[i]
        }
        return indexMode ? -1 : undefined
      }
      if (method === 'some' || method === 'every') {
        const wantsSome = method === 'some'
        for (let i = 0; i < source.length; i++) {
          const passed = Boolean(callback(source[i], i, source))
          if (wantsSome ? passed : !passed) return wantsSome
        }
        return !wantsSome
      }
      if (method === 'reduce' || method === 'reduceRight') {
        if (source.length === 0 && args.length < 2) throw new SafeEvalError('Reduce of empty array with no initial value')
        const reverse = method === 'reduceRight'
        let i = reverse ? source.length - 1 : 0
        let accumulator: unknown
        if (args.length >= 2) {
          accumulator = args[1]
        } else {
          accumulator = source[i]
          i += reverse ? -1 : 1
        }
        for (; reverse ? i >= 0 : i < source.length; i += reverse ? -1 : 1) {
          accumulator = callback(accumulator, source[i], i, source)
        }
        return accumulator
      }
      if (method === 'flatMap') {
        const out: unknown[] = []
        for (let i = 0; i < source.length; i++) {
          const value = callback(source[i], i, source)
          if (Array.isArray(value)) out.push(...value)
          else out.push(value)
          if (out.length > MAX_ARRAY_SIZE) throw new SafeEvalError('Resulting array exceeds maximum size')
        }
        return out
      }
      if (method === 'sort' && args.length > 0) {
        throw new SafeEvalError('sort() with a callback is not supported')
      }
    }

    this.checkDeadline()
    const result = fn.apply(obj, args)

    // Post-call size guards
    if (typeof result === 'string' && result.length > MAX_STRING_LENGTH) {
      throw new SafeEvalError('Resulting string exceeds maximum length')
    }
    if (Array.isArray(result) && result.length > MAX_ARRAY_SIZE) {
      throw new SafeEvalError('Resulting array exceeds maximum size')
    }

    return result
  }
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Safely evaluate a data-transformation expression against input context.
 *
 * This function uses a proper tokenizer + recursive-descent parser/evaluator.
 * It does NOT use eval(), new Function(), or any form of dynamic code execution.
 * Only whitelisted property accesses and method calls are permitted.
 *
 * @param code  - The expression string to evaluate
 * @param input - The root data context (accessible as `input` or `$`)
 * @returns The result of the expression
 * @throws {SafeEvalError} on syntax errors, forbidden access, or runtime errors
 */
export function safeEval(code: string, input: Record<string, unknown>): unknown {
  if (!code || code.trim().length === 0) return undefined
  if (code.length > MAX_CODE_LENGTH) {
    throw new SafeEvalError(`Code exceeds maximum length (${MAX_CODE_LENGTH} chars)`)
  }

  // Character-level fast reject for obviously dangerous patterns
  const dangerousPatterns = [
    'Function(', 'Function (', 'eval(', 'eval (',
    'new Function', 'require(', 'require (',
    'import(', 'import (',
    'process.', 'process[', 'process ',
    'global.', 'global[', 'globalThis',
    '__proto__', '__defineGetter__', '__defineSetter__',
    'constructor[', '.constructor.',
    'Reflect.', 'Proxy(',
  ]
  for (const pat of dangerousPatterns) {
    if (code.includes(pat)) {
      throw new SafeEvalError('Forbidden pattern detected')
    }
  }

  const tokens = tokenize(code)
  const evaluator = new SafeEvaluator(tokens, input)
  const result = evaluator.evaluate()

  if (!evaluator.atEnd()) {
    throw new SafeEvalError(`Unexpected token after expression: "${evaluator.peek().value}"`)
  }

  return result
}
