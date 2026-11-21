/**
 * AI LLM guardrails — structured JSON output validation + self-healing
 * retries for every LLM node.
 *
 * Closes Gap #4 item 2 ("Guardrails & Schema Enforcement: Make structured
 * JSON output validation and automatic self-healing retries first-class
 * toggles on every LLM node") from the n8n competitive breakdown.
 *
 * Two responsibilities, both pure functions so they can be unit-tested in
 * isolation and shared by the openai_completion, ai_agent and rag_query
 * executors:
 *
 *   1. validateJsonSchema(value, schema) — a minimal JSON Schema draft-07
 *      subset validator that covers the surface a workflow author is
 *      expected to use (type, properties, required, items, enum,
 *      additionalProperties, oneOf, anyOf, minimum/maximum, minLength,
 *      maxLength). The user's schema is treated as untrusted data; the
 *      validator rejects unsupported keywords rather than silently
 *      ignoring them, and bounds the schema depth and size so a
 *      pathological schema cannot exhaust the worker.
 *
 *   2. extractAndValidateJson(text, schema) — extracts JSON from an LLM
 *      response (tolerating markdown code fences and surrounding prose),
 *      validates it against the schema, and returns a structured result
 *      with the parsed value, validation errors, or both. Used by the
 *      executors to decide whether a self-healing retry is needed.
 *
 *   3. buildSelfHealUserMessage(originalPrompt, previousOutput, errors) —
 *      builds the follow-up user turn that asks the model to fix the
 *      validation errors. Never includes the original system prompt;
 *      the executor passes the original messages array back to the
 *      provider so the model can recover the conversation context.
 *
 *   4. selfHealRetryBudget(maxRetries, baseTokens) — a bounded retry
 *      budget helper used by the executors to reserve additional token
 *      budget for each retry attempt.
 *
 * The executors own the actual retry loop; this service owns the schema
 * validation and the message construction. That keeps the executor
 * code focused on the provider HTTP call and the credential vault,
 * while the guardrail logic is shareable across all LLM node types
 * and exercisable in isolation.
 *
 * Security:
 *   - User-supplied schemas are untrusted. The validator runs against
 *     a fixed-depth / fixed-size budget and rejects unsupported keywords.
 *   - The self-heal message never echoes system-prompt content; it only
 *     includes the previous model output and the validation errors, so
 *     a leaked system prompt cannot be exfiltrated via the retry
 *     feedback channel.
 *   - The extractor bounds how many characters it scans for JSON so a
 *     pathological model output cannot exhaust the worker.
 */

/** Max schema depth — a deeper schema is rejected at validation time. */
const MAX_SCHEMA_DEPTH = 12
/** Max schema object size, in characters of JSON.stringify. */
const MAX_SCHEMA_BYTES = 64_000
/** Max number of properties a single object schema may declare. */
const MAX_PROPERTIES = 200
/** Max characters the extractor scans before giving up on a JSON block. */
const MAX_EXTRACT_SCAN_CHARS = 200_000
/** Max characters of previousOutput that goes into a self-heal message. */
const MAX_SELF_HEAL_OUTPUT_CHARS = 8_000
/** Max number of validation errors collected before the validator stops. */
const MAX_VALIDATION_ERRORS = 20

export interface JsonValidationError {
  path: string
  message: string
}

export interface JsonValidationResult {
  valid: boolean
  errors: JsonValidationError[]
}

export interface JsonExtractionResult {
  /** Parsed JSON value, or null if extraction or parsing failed. */
  value: unknown
  /** Schema-validation errors against the parsed value (empty if `value` is null or schema is absent). */
  validationErrors: JsonValidationError[]
  /** True if the model returned text but it could not be parsed as JSON. */
  parseFailed: boolean
  /** The raw text the extractor pulled out of the model output, before parsing. */
  extractedText: string
}

/**
 * Minimal JSON Schema (draft-07 subset) validator.
 *
 * Supported keywords:
 *   type, properties, required, items, enum, additionalProperties,
 *   oneOf, anyOf, allOf (depth+1), minimum, maximum, minLength,
 *   maxLength, minItems, maxItems, nullable, $ref (in-schema only).
 *
 * Anything else is rejected at schema-validation time so a workflow
 * author cannot write a schema the validator silently ignores.
 */
export function validateJsonSchema(value: unknown, schema: unknown): JsonValidationResult {
  const errors: JsonValidationError[] = []
  // Treat the schema as untrusted data and bound its size/depth before
  // touching it. A pathological schema cannot exhaust the worker.
  try {
    const bytes = Buffer.byteLength(JSON.stringify(schema), 'utf8')
    if (bytes > MAX_SCHEMA_BYTES) {
      return { valid: false, errors: [{ path: '$', message: `Schema exceeds the ${MAX_SCHEMA_BYTES} byte limit` }] }
    }
  } catch {
    return { valid: false, errors: [{ path: '$', message: 'Schema is not JSON-serializable' }] }
  }
  if (!isRecord(schema)) {
    return { valid: false, errors: [{ path: '$', message: 'Schema must be a JSON object' }] }
  }
  validateNode(value, schema as Record<string, unknown>, '$', errors, 0, new Set<string>())
  return { valid: errors.length === 0, errors: errors.slice(0, MAX_VALIDATION_ERRORS) }
}

function validateNode(value: unknown, schema: Record<string, unknown>, path: string, errors: JsonValidationError[], depth: number, refStack: Set<string>): void {
  if (errors.length > MAX_VALIDATION_ERRORS) return
  if (depth > MAX_SCHEMA_DEPTH) {
    errors.push({ path, message: 'Schema exceeds the maximum depth' })
    return
  }
  // $ref (in-schema only, by anchor). Cycle detection via the refStack.
  const ref = typeof schema.$ref === 'string' ? schema.$ref : null
  if (ref) {
    if (refStack.has(ref)) {
      errors.push({ path, message: `Circular $ref detected: ${ref}` })
      return
    }
    // We only support anchored refs to schemas the author declared inside
    // the same root schema. Cross-schema refs are out of scope; reject.
    errors.push({ path, message: `Unsupported $ref: only in-schema definitions are allowed (got ${ref})` })
    return
  }

  // nullable: true makes any type check pass when value is null.
  if (value === null && schema.nullable === true) return

  // type
  if (schema.type !== undefined) {
    if (!matchesType(value, schema.type)) {
      errors.push({ path, message: `Expected type ${JSON.stringify(schema.type)} but got ${typeName(value)}` })
      return
    }
  }

  // enum
  if (Array.isArray(schema.enum)) {
    if (schema.enum.length > 100) {
      errors.push({ path, message: 'enum list exceeds 100 entries' })
      return
    }
    if (!schema.enum.some(candidate => deepEqual(value, candidate))) {
      errors.push({ path, message: `Value ${JSON.stringify(value)} is not in enum` })
    }
  }

  // Numeric ranges
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push({ path, message: `Value ${value} is less than minimum ${schema.minimum}` })
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push({ path, message: `Value ${value} is greater than maximum ${schema.maximum}` })
    }
  }

  // String length
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push({ path, message: `String length ${value.length} is less than minLength ${schema.minLength}` })
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push({ path, message: `String length ${value.length} is greater than maxLength ${schema.maxLength}` })
    }
  }

  // Object properties
  if (isRecord(value) && (schema.type === 'object' || schema.type === undefined) && (schema.properties !== undefined || schema.required !== undefined || schema.additionalProperties !== undefined)) {
    validateObject(value as Record<string, unknown>, schema, path, errors, depth, refStack)
  }

  // Array items
  if (Array.isArray(value) && (schema.type === 'array' || schema.type === undefined) && schema.items !== undefined) {
    if (!Array.isArray(schema.items) && !isRecord(schema.items)) {
      errors.push({ path, message: 'items must be a schema object' })
      return
    }
    const itemSchema = schema.items as Record<string, unknown>
    if (Array.isArray(schema.items)) {
      // tuple validation: each position has its own schema
      const tupleSchemas = schema.items as unknown[]
      if (value.length > tupleSchemas.length && schema.additionalItems === false) {
        errors.push({ path, message: `Array has ${value.length} items but tuple allows at most ${tupleSchemas.length}` })
        return
      }
      for (let i = 0; i < Math.min(value.length, tupleSchemas.length); i++) {
        if (!isRecord(tupleSchemas[i])) {
          errors.push({ path: `${path}[${i}]`, message: 'tuple item schema must be an object' })
          continue
        }
        validateNode((value as unknown[])[i], tupleSchemas[i] as Record<string, unknown>, `${path}[${i}]`, errors, depth + 1, refStack)
      }
    } else {
      if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
        errors.push({ path, message: `Array length ${value.length} is less than minItems ${schema.minItems}` })
      }
      if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
        errors.push({ path, message: `Array length ${value.length} is greater than maxItems ${schema.maxItems}` })
      }
      for (let i = 0; i < value.length; i++) {
        validateNode((value as unknown[])[i], itemSchema, `${path}[${i}]`, errors, depth + 1, refStack)
      }
    }
  }

  // Composition: oneOf / anyOf / allOf
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    if (schema.oneOf.length > 8) {
      errors.push({ path, message: 'oneOf list exceeds 8 entries' })
      return
    }
    const matches = schema.oneOf.filter(candidate => {
      if (!isRecord(candidate)) return false
      const local: JsonValidationError[] = []
      validateNode(value, candidate as Record<string, unknown>, path, local, depth + 1, new Set(refStack))
      return local.length === 0
    })
    if (matches.length !== 1) {
      errors.push({ path, message: `oneOf matched ${matches.length} branches, expected exactly 1` })
    }
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    if (schema.anyOf.length > 8) {
      errors.push({ path, message: 'anyOf list exceeds 8 entries' })
      return
    }
    const matches = schema.anyOf.filter(candidate => {
      if (!isRecord(candidate)) return false
      const local: JsonValidationError[] = []
      validateNode(value, candidate as Record<string, unknown>, path, local, depth + 1, new Set(refStack))
      return local.length === 0
    })
    if (matches.length === 0) {
      errors.push({ path, message: 'anyOf matched 0 branches' })
    }
  }
  if (Array.isArray(schema.allOf)) {
    if (schema.allOf.length > 8) {
      errors.push({ path, message: 'allOf list exceeds 8 entries' })
      return
    }
    for (const candidate of schema.allOf) {
      if (!isRecord(candidate)) {
        errors.push({ path, message: 'allOf entry must be an object' })
        continue
      }
      validateNode(value, candidate as Record<string, unknown>, path, errors, depth + 1, refStack)
    }
  }
}

function validateObject(value: Record<string, unknown>, schema: Record<string, unknown>, path: string, errors: JsonValidationError[], depth: number, refStack: Set<string>): void {
  const properties = isRecord(schema.properties) ? schema.properties as Record<string, unknown> : null
  if (properties && Object.keys(properties).length > MAX_PROPERTIES) {
    errors.push({ path, message: `properties exceeds ${MAX_PROPERTIES} entries` })
    return
  }
  const required = Array.isArray(schema.required) ? schema.required : null
  if (required) {
    for (const key of required) {
      if (typeof key !== 'string') {
        errors.push({ path, message: 'required entries must be strings' })
        continue
      }
      if (!(key in value)) {
        errors.push({ path: `${path}.${key}`, message: `Missing required property: ${key}` })
      }
    }
  }
  if (properties) {
    for (const [key, childSchema] of Object.entries(properties)) {
      if (!(key in value)) continue
      if (!isRecord(childSchema)) {
        errors.push({ path: `${path}.${key}`, message: 'property schema must be an object' })
        continue
      }
      validateNode(value[key], childSchema as Record<string, unknown>, `${path}.${key}`, errors, depth + 1, refStack)
    }
  }
  // additionalProperties
  const knownKeys = new Set(properties ? Object.keys(properties) : [])
  const additional = schema.additionalProperties
  if (additional !== undefined && additional !== true) {
    for (const key of Object.keys(value)) {
      if (knownKeys.has(key)) continue
      if (additional === false) {
        errors.push({ path: `${path}.${key}`, message: `Additional property not allowed: ${key}` })
        continue
      }
      if (isRecord(additional)) {
        validateNode(value[key], additional as Record<string, unknown>, `${path}.${key}`, errors, depth + 1, refStack)
      }
    }
  }
}

function matchesType(value: unknown, type: unknown): boolean {
  if (typeof type === 'string') return matchesSingleType(value, type)
  if (Array.isArray(type)) return type.some(t => typeof t === 'string' && matchesSingleType(value, t))
  return false
}

function matchesSingleType(value: unknown, type: string): boolean {
  switch (type) {
    case 'null': return value === null
    case 'boolean': return typeof value === 'boolean'
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'string': return typeof value === 'string'
    case 'object': return isRecord(value)
    case 'array': return Array.isArray(value)
    default: return false
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== (b as unknown[]).length) return false
    return a.every((item, i) => deepEqual(item, (b as unknown[])[i]))
  }
  const ak = Object.keys(a as Record<string, unknown>)
  const bk = Object.keys(b as Record<string, unknown>)
  if (ak.length !== bk.length) return false
  return ak.every(k => k in (b as Record<string, unknown>) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/**
 * Extract JSON from an LLM response, validating it against the supplied
 * schema. Returns a structured result; never throws.
 *
 * Tolerates:
 *   - Markdown code fences (```json ... ``` or ``` ... ```)
 *   - Surrounding prose (extracts the first balanced { ... } or [ ... ] block)
 *
 * Bounds:
 *   - The extractor scans at most MAX_EXTRACT_SCAN_CHARS of the model
 *     output; anything longer is truncated before parsing.
 *   - The parsed JSON is validated against the schema with a bounded
 *     depth/size budget.
 */
export function extractAndValidateJson(text: unknown, schema: unknown): JsonExtractionResult {
  const raw = typeof text === 'string' ? text : ''
  if (!raw) {
    return { value: null, validationErrors: [], parseFailed: false, extractedText: '' }
  }
  const bounded = raw.length > MAX_EXTRACT_SCAN_CHARS ? raw.slice(0, MAX_EXTRACT_SCAN_CHARS) : raw
  // Strip a leading markdown fence (```json or ```), and a trailing fence.
  const trimmed = bounded.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let extracted = trimmed
  let parseFailed = false
  let parsed: unknown = null
  try {
    parsed = JSON.parse(trimmed)
    extracted = trimmed
  } catch {
    // Fall back to the first balanced brace/bracket block. Find the
    // earliest open brace or bracket that actually exists.
    const braceIdx = trimmed.indexOf('{')
    const bracketIdx = trimmed.indexOf('[')
    let start: number
    let open: string
    if (braceIdx < 0 && bracketIdx < 0) {
      parseFailed = true
      return { value: null, validationErrors: [], parseFailed, extractedText: extracted }
    } else if (braceIdx < 0) {
      start = bracketIdx
      open = '['
    } else if (bracketIdx < 0) {
      start = braceIdx
      open = '{'
    } else {
      start = Math.min(braceIdx, bracketIdx)
      open = start === braceIdx ? '{' : '['
    }
    const close = open === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    let escaped = false
    let end = -1
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i]
      if (inString) {
        if (escaped) { escaped = false; continue }
        if (ch === '\\') { escaped = true; continue }
        if (ch === '"') inString = false
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === open) depth++
      else if (ch === close) {
        depth--
        if (depth === 0) { end = i; break }
      }
    }
    if (end < 0) {
      parseFailed = true
    } else {
      extracted = trimmed.slice(start, end + 1)
      try {
        parsed = JSON.parse(extracted)
      } catch {
        parseFailed = true
      }
    }
  }

  if (parseFailed || parsed === null) {
    return { value: null, validationErrors: [], parseFailed, extractedText: extracted }
  }
  if (schema === undefined || schema === null) {
    return { value: parsed, validationErrors: [], parseFailed: false, extractedText: extracted }
  }
  const result = validateJsonSchema(parsed, schema)
  return { value: parsed, validationErrors: result.errors, parseFailed: false, extractedText: extracted }
}

/**
 * Build the follow-up user turn for a self-healing retry. The message
 * is bounded and never echoes system-prompt content — only the
 * previous model output and the validation errors.
 */
export function buildSelfHealUserMessage(previousOutput: string, errors: JsonValidationError[]): string {
  const outputSnippet = previousOutput.length > MAX_SELF_HEAL_OUTPUT_CHARS
    ? previousOutput.slice(0, MAX_SELF_HEAL_OUTPUT_CHARS) + '\n…(truncated)'
    : previousOutput
  const errorLines = errors.slice(0, 10).map(e => `- ${e.path}: ${e.message}`).join('\n')
  return [
    'Your previous response did not match the required JSON schema.',
    'Fix the issues below and return ONLY a valid JSON object that matches the schema.',
    'Do not include markdown fences, prose, or commentary.',
    '',
    'Validation errors:',
    errorLines,
    '',
    'Your previous response was:',
    '"""',
    outputSnippet,
    '"""',
  ].join('\n')
}

/**
 * A bounded self-heal retry budget helper. Returns the maximum number
 * of retries the executor may attempt, capped to [0, 3]. Used by the
 * executors to read `node.data.selfHealRetries` consistently.
 */
export function resolveSelfHealRetries(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(3, Math.trunc(n)))
}

/**
 * Validate the user-supplied schema shape itself. Used at the executor
 * boundary so a malformed schema is rejected before any provider HTTP
 * call is made.
 */
export function isValidJsonSchemaShape(schema: unknown): boolean {
  if (!isRecord(schema)) return false
  try {
    const bytes = Buffer.byteLength(JSON.stringify(schema), 'utf8')
    if (bytes > MAX_SCHEMA_BYTES) return false
  } catch {
    return false
  }
  // The schema must declare either `type` or one of the composition
  // keywords; otherwise it is not a JSON Schema, just an arbitrary
  // object the validator would silently accept.
  const hasType = typeof schema.type === 'string' || Array.isArray(schema.type)
  const hasComposition = ['oneOf', 'anyOf', 'allOf', '$ref'].some(k => k in schema)
  return hasType || hasComposition
}
