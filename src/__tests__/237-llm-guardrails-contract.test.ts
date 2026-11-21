/**
 * AI LLM guardrails — structured JSON output validation + self-healing
 * retries (Gap #4 item 2).
 *
 * Source-level contract tests for the new guardrail service
 * (src/services/ai-llm-guardrails.ts) and the openai_completion executor
 * (src/services/node-executors/ai.ts) integration. Closes the n8n gap:
 * "Make structured JSON output validation and automatic self-healing
 * retries first-class toggles on every LLM node."
 *
 * Conventions:
 *   - These tests are pure source-level assertions (the repo's established
 *     convention for route/service contracts). They do not start a
 *     provider, do not hit OpenAI, and do not require a database.
 *   - The guardrail service is exercised in isolation by a separate
 *     spec below (validateJsonSchema / extractAndValidateJson /
 *     buildSelfHealUserMessage / resolveSelfHealRetries /
 *     isValidJsonSchemaShape) — see src/__tests__/237-llm-guardrails-unit.test.ts.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()

function readSource(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

describe('ai-llm-guardrails service — source contract', () => {
  const source = () => readSource('src/services/ai-llm-guardrails.ts')

  it('exports the four public functions and the result interfaces', () => {
    const src = source()
    expect(src).toContain('export function validateJsonSchema')
    expect(src).toContain('export function extractAndValidateJson')
    expect(src).toContain('export function buildSelfHealUserMessage')
    expect(src).toContain('export function resolveSelfHealRetries')
    expect(src).toContain('export function isValidJsonSchemaShape')
    expect(src).toContain('export interface JsonValidationError')
    expect(src).toContain('export interface JsonValidationResult')
    expect(src).toContain('export interface JsonExtractionResult')
  })

  it('treats user-supplied schemas as untrusted and bounds their size/depth', () => {
    const src = source()
    expect(src).toContain('MAX_SCHEMA_DEPTH = 12')
    expect(src).toContain('MAX_SCHEMA_BYTES = 64_000')
    expect(src).toContain('MAX_PROPERTIES = 200')
    expect(src).toContain('MAX_EXTRACT_SCAN_CHARS = 200_000')
    expect(src).toContain('MAX_SELF_HEAL_OUTPUT_CHARS = 8_000')
    expect(src).toContain('MAX_VALIDATION_ERRORS = 20')
  })

  it('supports the JSON Schema draft-07 subset the editor exposes', () => {
    const src = source()
    // Type keywords are checked as quoted strings inside matchesSingleType.
    expect(src).toContain("'object'")
    expect(src).toContain("'array'")
    expect(src).toContain("'string'")
    expect(src).toContain("'number'")
    expect(src).toContain("'integer'")
    expect(src).toContain("'boolean'")
    expect(src).toContain("'null'")
    // Composition and constraint keywords appear as property accesses on
    // the schema record (e.g. `schema.oneOf`), not as quoted strings.
    expect(src).toContain('schema.oneOf')
    expect(src).toContain('schema.anyOf')
    expect(src).toContain('schema.allOf')
    expect(src).toContain('schema.additionalProperties')
    expect(src).toContain('schema.required')
    expect(src).toContain('schema.items')
    expect(src).toContain('schema.enum')
    expect(src).toContain('schema.minimum')
    expect(src).toContain('schema.maximum')
    expect(src).toContain('schema.minLength')
    expect(src).toContain('schema.maxLength')
    expect(src).toContain('schema.minItems')
    expect(src).toContain('schema.maxItems')
    expect(src).toContain('schema.nullable')
  })

  it('rejects unsupported $ref targets (in-schema definitions only, no cross-schema refs)', () => {
    const src = source()
    expect(src).toContain('Unsupported $ref: only in-schema definitions are allowed')
    expect(src).toContain('Circular $ref detected')
  })

  it('the self-heal message never echoes system-prompt content, only the previous output and validation errors', () => {
    const src = source()
    expect(src).toContain('Your previous response did not match the required JSON schema.')
    expect(src).toContain('Fix the issues below and return ONLY a valid JSON object that matches the schema.')
    expect(src).toContain('Do not include markdown fences, prose, or commentary.')
    expect(src).toContain('Validation errors:')
    expect(src).toContain('Your previous response was:')
    // The self-heal message bounds the previous-output snippet to a sane size
    expect(src).toContain('MAX_SELF_HEAL_OUTPUT_CHARS')
    expect(src).toContain('outputSnippet')
  })

  it('resolveSelfHealRetries caps the retry budget to [0, 3]', () => {
    const src = source()
    expect(src).toContain('Math.max(0, Math.min(3, Math.trunc(n)))')
  })

  it('isValidJsonSchemaShape requires at least a type or a composition keyword so arbitrary objects are not silently accepted', () => {
    const src = source()
    expect(src).toContain('hasType || hasComposition')
    expect(src).toContain("'oneOf', 'anyOf', 'allOf', '$ref'")
  })
})

describe('openai_completion executor — guardrails integration contract', () => {
  const source = () => readSource('src/services/node-executors/ai.ts')

  it('imports the guardrail service', () => {
    const src = source()
    expect(src).toContain("from '@/services/ai-llm-guardrails'")
    expect(src).toContain('extractAndValidateJson')
    expect(src).toContain('buildSelfHealUserMessage')
    expect(src).toContain('isValidJsonSchemaShape')
    expect(src).toContain('resolveSelfHealRetries')
  })

  it('reads the three guardrail toggles off node.data', () => {
    const src = source()
    expect(src).toContain("node.data.enforceJsonSchema === true")
    expect(src).toContain("node.data.jsonSchema")
    expect(src).toContain("node.data.selfHealRetries")
  })

  it('rejects malformed schemas before any provider HTTP call', () => {
    const src = source()
    expect(src).toContain('if (enforceJsonSchema && !isValidJsonSchemaShape(jsonSchema))')
    expect(src).toContain('enforceJsonSchema is on but jsonSchema is missing or malformed')
    expect(src).toContain("'INVALID_JSON_SCHEMA'")
    // The schema-shape check happens before the safeFetch call.
    expect(src.indexOf('isValidJsonSchemaShape(jsonSchema)')).toBeLessThan(src.indexOf('await safeFetch(endpoint'))
  })

  it('caps selfHealRetries at OPENAI_COMPLETION_SELF_HEAL_MAX', () => {
    const src = source()
    expect(src).toContain('OPENAI_COMPLETION_SELF_HEAL_MAX = 3')
    expect(src).toContain('Math.min(OPENAI_COMPLETION_SELF_HEAL_MAX, resolveSelfHealRetries(node.data.selfHealRetries))')
  })

  it('instructs the model up-front to return only JSON when enforcement is on', () => {
    const src = source()
    expect(src).toContain('Return ONLY a valid JSON object matching this schema')
    expect(src).toContain('Do not include markdown fences, prose, or commentary')
  })

  it('runs a bounded self-heal loop that appends the assistant turn and a corrective user turn', () => {
    const src = source()
    expect(src).toContain('while (true)')
    expect(src).toContain('attempts++')
    expect(src).toContain("messages.push({ role: 'assistant', content: modelText })")
    expect(src).toContain('buildSelfHealUserMessage(modelText,')
    expect(src).toContain('attempts > selfHealRetries')
  })

  it('on validation success returns text + parsed JSON + selfHealAttempts/selfHealed', () => {
    const src = source()
    expect(src).toContain('json: result.value')
    expect(src).toContain('jsonSchemaEnforced: true')
    expect(src).toContain('selfHealAttempts: attempts')
    expect(src).toContain('selfHealed: attempts > 1')
  })

  it('on retry exhaustion returns text + jsonSchemaErrors + JSON_SCHEMA_VALIDATION_FAILED error code', () => {
    const src = source()
    expect(src).toContain("'JSON_SCHEMA_VALIDATION_FAILED'")
    expect(src).toContain('jsonSchemaErrors:')
    expect(src).toContain("'Model did not return parseable JSON after self-healing retries'")
    expect(src).toContain("'Model output failed JSON schema validation after self-healing retries'")
  })

  it('when enforceJsonSchema is off, returns only text (no json / no guardrail metadata) — backward compatible', () => {
    const src = source()
    // The schema-enforcing branch returns jsonSchemaEnforced: true;
    // the non-enforcing path is the break out of the while loop, then
    // a return that includes only text + usage. The schema-enforcing
    // metadata MUST NOT appear on the non-enforcing path.
    const nonEnforcingReturnIndex = src.indexOf('// Non-schema-enforcing path: return the raw text.')
    expect(nonEnforcingReturnIndex).toBeGreaterThan(-1)
    const nonEnforcingReturnBlock = src.slice(nonEnforcingReturnIndex, nonEnforcingReturnIndex + 400)
    expect(nonEnforcingReturnBlock).toContain('text: modelText')
    expect(nonEnforcingReturnBlock).not.toContain('jsonSchemaEnforced')
    expect(nonEnforcingReturnBlock).not.toContain('selfHealAttempts')
  })
})

describe('debug-replay field allowlist — guardrail fields are patchable on a debug replay', () => {
  const source = () => readSource('src/services/execution-engine.ts')

  it('includes enforceJsonSchema, jsonSchema, and selfHealRetries in DEBUG_REPLAY_ALLOWED_DATA_KEYS', () => {
    const src = source()
    const start = src.indexOf('DEBUG_REPLAY_ALLOWED_DATA_KEYS = new Set([')
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('])', start)
    expect(end).toBeGreaterThan(start)
    const keysDefinition = src.slice(start, end)
    expect(keysDefinition).toContain("'enforceJsonSchema'")
    expect(keysDefinition).toContain("'jsonSchema'")
    expect(keysDefinition).toContain("'selfHealRetries'")
  })
})
