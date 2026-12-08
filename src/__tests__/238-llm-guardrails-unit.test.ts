/**
 * AI LLM guardrails — unit tests for the guardrail service.
 *
 * Exercises validateJsonSchema / extractAndValidateJson /
 * buildSelfHealUserMessage / resolveSelfHealRetries /
 * isValidJsonSchemaShape in isolation. Pure functions, no provider
 * HTTP, no database, no mocking required.
 */

import { describe, expect, it } from 'bun:test'
import {
  validateJsonSchema,
  extractAndValidateJson,
  buildSelfHealUserMessage,
  resolveSelfHealRetries,
  isValidJsonSchemaShape,
} from '@/services/ai-llm-guardrails'

describe('validateJsonSchema — type checks', () => {
  it('accepts a value whose type matches the schema type', () => {
    expect(validateJsonSchema('hello', { type: 'string' }).valid).toBe(true)
    expect(validateJsonSchema(42, { type: 'number' }).valid).toBe(true)
    expect(validateJsonSchema(42, { type: 'integer' }).valid).toBe(true)
    expect(validateJsonSchema(4.5, { type: 'number' }).valid).toBe(true)
    expect(validateJsonSchema(4.5, { type: 'integer' }).valid).toBe(false)
    expect(validateJsonSchema(true, { type: 'boolean' }).valid).toBe(true)
    expect(validateJsonSchema(null, { type: 'null' }).valid).toBe(true)
    expect(validateJsonSchema({}, { type: 'object' }).valid).toBe(true)
    expect(validateJsonSchema([], { type: 'array' }).valid).toBe(true)
  })

  it('accepts a nullable type when value is null', () => {
    expect(validateJsonSchema(null, { type: 'string', nullable: true }).valid).toBe(true)
    expect(validateJsonSchema(null, { type: 'string' }).valid).toBe(false)
  })

  it('accepts array-valued types (string | number)', () => {
    expect(validateJsonSchema('x', { type: ['string', 'number'] }).valid).toBe(true)
    expect(validateJsonSchema(7, { type: ['string', 'number'] }).valid).toBe(true)
    expect(validateJsonSchema(true, { type: ['string', 'number'] }).valid).toBe(false)
  })

  it('rejects unsupported type strings', () => {
    expect(validateJsonSchema('x', { type: 'bigint' as unknown as string }).valid).toBe(false)
  })
})

describe('validateJsonSchema — object rules', () => {
  it('enforces required fields', () => {
    const result = validateJsonSchema({ a: 1 }, {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'string' } },
      required: ['a', 'b'],
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.path === '$.b' && e.message.includes('Missing required property: b'))).toBe(true)
  })

  it('validates nested properties against their schemas', () => {
    const result = validateJsonSchema({ a: 'not a number' }, {
      type: 'object',
      properties: { a: { type: 'number' } },
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.path === '$.a')).toBe(true)
  })

  it('additionalProperties: false rejects unknown keys', () => {
    const result = validateJsonSchema({ a: 1, c: 2 }, {
      type: 'object',
      properties: { a: { type: 'number' } },
      additionalProperties: false,
    })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.path === '$.c' && e.message.includes('Additional property not allowed: c'))).toBe(true)
  })

  it('additionalProperties as a schema validates unknown keys against it', () => {
    const result = validateJsonSchema({ a: 1, c: 'ok' }, {
      type: 'object',
      properties: { a: { type: 'number' } },
      additionalProperties: { type: 'string' },
    })
    expect(result.valid).toBe(true)
    const result2 = validateJsonSchema({ a: 1, c: 5 }, {
      type: 'object',
      properties: { a: { type: 'number' } },
      additionalProperties: { type: 'string' },
    })
    expect(result2.valid).toBe(false)
  })

  it('rejects schemas with more than 200 properties', () => {
    const huge: Record<string, unknown> = { type: 'object' }
    const props: Record<string, unknown> = {}
    for (let i = 0; i < 201; i++) props[`k${i}`] = { type: 'number' }
    huge.properties = props
    const result = validateJsonSchema({}, huge)
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.message.includes('properties exceeds'))).toBe(true)
  })
})

describe('validateJsonSchema — array rules', () => {
  it('validates each item against the items schema', () => {
    const result = validateJsonSchema([1, 2, 'oops'], { type: 'array', items: { type: 'number' } })
    expect(result.valid).toBe(false)
    expect(result.errors.some(e => e.path === '$[2]')).toBe(true)
  })

  it('enforces minItems / maxItems', () => {
    expect(validateJsonSchema([1, 2], { type: 'array', items: { type: 'number' }, minItems: 3 }).valid).toBe(false)
    expect(validateJsonSchema([1, 2, 3, 4], { type: 'array', items: { type: 'number' }, maxItems: 3 }).valid).toBe(false)
  })

  it('supports tuple validation with additionalItems: false', () => {
    const result = validateJsonSchema([1, 'a', 'b'], {
      type: 'array',
      items: [{ type: 'number' }, { type: 'string' }],
      additionalItems: false,
    })
    expect(result.valid).toBe(false)
  })
})

describe('validateJsonSchema — numeric and string ranges', () => {
  it('enforces minimum / maximum', () => {
    expect(validateJsonSchema(5, { type: 'number', minimum: 10 }).valid).toBe(false)
    expect(validateJsonSchema(15, { type: 'number', maximum: 10 }).valid).toBe(false)
  })

  it('enforces minLength / maxLength', () => {
    expect(validateJsonSchema('ab', { type: 'string', minLength: 3 }).valid).toBe(false)
    expect(validateJsonSchema('abcde', { type: 'string', maxLength: 3 }).valid).toBe(false)
  })
})

describe('validateJsonSchema — enum', () => {
  it('accepts values that match an enum entry', () => {
    expect(validateJsonSchema('open', { type: 'string', enum: ['open', 'closed'] }).valid).toBe(true)
    expect(validateJsonSchema('pending', { type: 'string', enum: ['open', 'closed'] }).valid).toBe(false)
  })
})

describe('validateJsonSchema — composition', () => {
  it('oneOf matches exactly one branch', () => {
    const schema = {
      oneOf: [{ type: 'string' }, { type: 'number' }],
    }
    expect(validateJsonSchema('x', schema).valid).toBe(true)
    expect(validateJsonSchema(5, schema).valid).toBe(true)
    // null matches neither branch — should fail
    expect(validateJsonSchema(null, schema).valid).toBe(false)
  })

  it('anyOf matches at least one branch', () => {
    const schema = { anyOf: [{ type: 'string' }, { type: 'number' }] }
    expect(validateJsonSchema('x', schema).valid).toBe(true)
    expect(validateJsonSchema(5, schema).valid).toBe(true)
    expect(validateJsonSchema(true, schema).valid).toBe(false)
  })

  it('allOf requires every branch to match', () => {
    const schema = {
      allOf: [
        { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'string' } }, required: ['b'] },
      ],
    }
    expect(validateJsonSchema({ a: 1, b: 'x' }, schema).valid).toBe(true)
    expect(validateJsonSchema({ a: 1 }, schema).valid).toBe(false)
  })

  it('rejects composition lists over 8 entries', () => {
    const long: unknown[] = Array.from({ length: 9 }, () => ({ type: 'string' }))
    expect(validateJsonSchema('x', { oneOf: long }).valid).toBe(false)
    expect(validateJsonSchema('x', { anyOf: long }).valid).toBe(false)
    expect(validateJsonSchema('x', { allOf: long }).valid).toBe(false)
  })
})

describe('validateJsonSchema — $ref', () => {
  it('rejects $ref targets (only in-schema definitions are allowed)', () => {
    expect(validateJsonSchema('x', { $ref: '#/definitions/Foo' }).valid).toBe(false)
  })
})

describe('validateJsonSchema — schema bounds', () => {
  it('rejects schemas that are not objects', () => {
    expect(validateJsonSchema('x', 'not a schema').valid).toBe(false)
    expect(validateJsonSchema('x', 42).valid).toBe(false)
    expect(validateJsonSchema('x', null).valid).toBe(false)
  })

  it('rejects schemas over the byte limit', () => {
    const huge = { type: 'string', description: 'x'.repeat(80_000) }
    expect(validateJsonSchema('x', huge).valid).toBe(false)
  })

  it('rejects schemas with depth > 12', () => {
    // Build a deeply nested object schema
    let inner: Record<string, unknown> = { type: 'string' }
    for (let i = 0; i < 15; i++) {
      inner = { type: 'object', properties: { nest: inner } }
    }
    const result = validateJsonSchema({ nest: { nest: 'x' } }, inner)
    expect(result.valid).toBe(false)
  })
})

describe('extractAndValidateJson — extraction tolerance', () => {
  it('parses plain JSON', () => {
    const r = extractAndValidateJson('{"a":1}', { type: 'object', properties: { a: { type: 'number' } } })
    expect(r.parseFailed).toBe(false)
    expect(r.validationErrors.length).toBe(0)
    expect((r.value as Record<string, unknown>).a).toBe(1)
  })

  it('strips markdown fences', () => {
    const r = extractAndValidateJson('```json\n{"a":1}\n```', { type: 'object' })
    expect(r.parseFailed).toBe(false)
    expect(r.value).toEqual({ a: 1 })
  })

  it('extracts the first balanced JSON block from surrounding prose', () => {
    const r = extractAndValidateJson('Here is the answer:\n{"a":1}\nThat is all.', { type: 'object' })
    expect(r.parseFailed).toBe(false)
    expect(r.value).toEqual({ a: 1 })
  })

  it('extracts a JSON array', () => {
    const r = extractAndValidateJson('Result: [1,2,3]', { type: 'array', items: { type: 'number' } })
    expect(r.parseFailed).toBe(false)
    expect(r.value).toEqual([1, 2, 3])
  })

  it('reports parseFailed when no JSON is present', () => {
    const r = extractAndValidateJson('not json at all', { type: 'object' })
    expect(r.parseFailed).toBe(true)
    expect(r.value).toBe(null)
  })

  it('tolerates braces inside JSON strings', () => {
    const r = extractAndValidateJson('{"a":"}{"}', { type: 'object' })
    expect(r.parseFailed).toBe(false)
    expect((r.value as Record<string, unknown>).a).toBe('}{')
  })

  it('skips schema validation when schema is null/undefined', () => {
    const r1 = extractAndValidateJson('{"a":1}', undefined)
    expect(r1.validationErrors.length).toBe(0)
    const r2 = extractAndValidateJson('{"a":1}', null)
    expect(r2.validationErrors.length).toBe(0)
  })

  it('returns validation errors when schema does not match', () => {
    const r = extractAndValidateJson('{"a":"x"}', { type: 'object', properties: { a: { type: 'number' } } })
    expect(r.validationErrors.length).toBeGreaterThan(0)
    expect(r.validationErrors.some(e => e.path === '$.a')).toBe(true)
  })

  it('handles empty input without throwing', () => {
    const r = extractAndValidateJson('', { type: 'object' })
    expect(r.value).toBe(null)
    expect(r.parseFailed).toBe(false)
  })

  it('truncates inputs longer than the scan budget', () => {
    const huge = 'x'.repeat(300_000) + '{"a":1}'
    const r = extractAndValidateJson(huge, { type: 'object' })
    // The truncated input ends before the JSON block, so extraction should fail.
    expect(r.parseFailed).toBe(true)
  })
})

describe('buildSelfHealUserMessage', () => {
  it('builds a corrective user turn that includes the validation errors', () => {
    const msg = buildSelfHealUserMessage('{"a":"x"}', [{ path: '$.a', message: 'Expected type number but got string' }])
    expect(msg).toContain('Your previous response did not match the required JSON schema.')
    expect(msg).toContain('$.a: Expected type number but got string')
    expect(msg).toContain('Your previous response was:')
    expect(msg).toContain('{"a":"x"}')
  })

  it('truncates the previous-output snippet when it is too long', () => {
    const huge = 'x'.repeat(20_000)
    const msg = buildSelfHealUserMessage(huge, [{ path: '$', message: 'fail' }])
    expect(msg).toContain('(truncated)')
    expect(msg.length).toBeLessThan(20_000 + 2000)
  })

  it('never includes a system prompt reference', () => {
    const msg = buildSelfHealUserMessage('{"a":1}', [{ path: '$', message: 'fail' }])
    expect(msg.toLowerCase()).not.toContain('system prompt')
  })

  it('caps the number of error lines at 10', () => {
    const errors = Array.from({ length: 30 }, (_, i) => ({ path: `$[${i}]`, message: `err ${i}` }))
    const msg = buildSelfHealUserMessage('{}', errors)
    // The slice takes 10 — so err 9 should be present and err 10 should not.
    expect(msg).toContain('err 9')
    expect(msg).not.toContain('err 10')
  })
})

describe('resolveSelfHealRetries', () => {
  it('returns 0 for invalid inputs', () => {
    expect(resolveSelfHealRetries(undefined)).toBe(0)
    expect(resolveSelfHealRetries(null)).toBe(0)
    expect(resolveSelfHealRetries('not a number')).toBe(0)
    expect(resolveSelfHealRetries(NaN)).toBe(0)
  })

  it('caps the value at 3', () => {
    expect(resolveSelfHealRetries(10)).toBe(3)
    expect(resolveSelfHealRetries(100)).toBe(3)
  })

  it('caps the value below 0', () => {
    expect(resolveSelfHealRetries(-5)).toBe(0)
  })

  it('returns the integer value when in range', () => {
    expect(resolveSelfHealRetries(0)).toBe(0)
    expect(resolveSelfHealRetries(1)).toBe(1)
    expect(resolveSelfHealRetries(2)).toBe(2)
    expect(resolveSelfHealRetries(3)).toBe(3)
    expect(resolveSelfHealRetries(2.9)).toBe(2)
  })
})

describe('isValidJsonSchemaShape', () => {
  it('accepts a schema with a type', () => {
    expect(isValidJsonSchemaShape({ type: 'object' })).toBe(true)
    expect(isValidJsonSchemaShape({ type: 'string' })).toBe(true)
    expect(isValidJsonSchemaShape({ type: ['string', 'number'] })).toBe(true)
  })

  it('accepts a schema with a composition keyword', () => {
    expect(isValidJsonSchemaShape({ oneOf: [{ type: 'string' }] })).toBe(true)
    expect(isValidJsonSchemaShape({ anyOf: [{ type: 'string' }] })).toBe(true)
    expect(isValidJsonSchemaShape({ allOf: [{ type: 'string' }] })).toBe(true)
    expect(isValidJsonSchemaShape({ $ref: '#/definitions/Foo' })).toBe(true)
  })

  it('rejects arbitrary objects that have no type and no composition keyword', () => {
    expect(isValidJsonSchemaShape({})).toBe(false)
    expect(isValidJsonSchemaShape({ description: 'not a schema' })).toBe(false)
  })

  it('rejects non-object schemas', () => {
    expect(isValidJsonSchemaShape(null)).toBe(false)
    expect(isValidJsonSchemaShape('not a schema')).toBe(false)
    expect(isValidJsonSchemaShape(42)).toBe(false)
  })

  it('rejects schemas over the byte limit', () => {
    expect(isValidJsonSchemaShape({ type: 'string', description: 'x'.repeat(80_000) })).toBe(false)
  })
})
