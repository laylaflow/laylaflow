/**
 * Data Store "Query Rows": multi-condition matching (the ready-row pattern —
 * a Schedule Trigger queries rows where status == "approved" and
 * scheduled_at <= now(), publishes them, then updates status = "published").
 * Covers condition parsing/validation, every operator, the now() token,
 * the executor registration, and the wired ready-row template.
 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { get } from '@/services/node-executor-registry'
import {
  DATA_STORE_QUERY_OPS,
  matchCondition,
  matchRow,
  parseQueryConditions,
  resolveQueryValue,
} from '@/lib/data-store-query'

const read = (path: string) => readFileSync(path, 'utf8')

describe('query conditions — parsing and validation', () => {
  test('requires at least one well-formed condition', () => {
    expect(parseQueryConditions(undefined).ok).toBe(false)
    expect(parseQueryConditions([]).ok).toBe(false)
    expect(parseQueryConditions([{ column: 'Status' }]).ok).toBe(false)
    expect(parseQueryConditions([{ column: 'Status', op: 'eq' }]).ok).toBe(false)
    expect(parseQueryConditions([{ column: '', op: 'eq', value: 'x' }]).ok).toBe(false)
    expect(parseQueryConditions([{ column: 'Status', op: 'regex', value: 'x' }]).ok).toBe(false)
    expect(parseQueryConditions(['nope']).ok).toBe(false)
  })

  test('accepts a list of { column, op, value } rows', () => {
    const parsed = parseQueryConditions([
      { column: 'Status', op: 'eq', value: 'approved' },
      { column: 'scheduled_at', op: 'lte', value: 'now()' },
    ])
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.conditions).toHaveLength(2)
      expect(parsed.conditions[0]).toEqual({ column: 'Status', op: 'eq', value: 'approved' })
    }
  })

  test('every operator is known', () => {
    expect(DATA_STORE_QUERY_OPS).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains'])
  })
})

describe('query matching', () => {
  const now = () => '2026-12-01T09:00:00.000Z'

  test('eq/neq compare values (and numbers inside strings)', () => {
    const row = { Status: 'approved', Amount: '1500' }
    expect(matchCondition(row, { column: 'Status', op: 'eq', value: 'approved' }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Status', op: 'eq', value: 'rejected' }, now)).toBe(false)
    expect(matchCondition(row, { column: 'Status', op: 'neq', value: 'rejected' }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Amount', op: 'eq', value: 1500 }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Amount', op: 'neq', value: 999 }, now)).toBe(true)
  })

  test('gt/gte/lt/lte compare numerically when both sides are numeric', () => {
    const row = { Stock: 5 }
    expect(matchCondition(row, { column: 'Stock', op: 'gt', value: 3 }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Stock', op: 'lte', value: '5' }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Stock', op: 'lt', value: 5 }, now)).toBe(false)
  })

  test('ISO timestamps (including the now() token) compare as text', () => {
    const row = { scheduled_at: '2026-11-30T00:00:00.000Z' }
    // Due: scheduled_at <= now().
    expect(matchCondition(row, { column: 'scheduled_at', op: 'lte', value: 'now()' }, now)).toBe(true)
    expect(matchCondition(row, { column: 'scheduled_at', op: 'gte', value: 'now()' }, now)).toBe(false)
    const future = { scheduled_at: '2027-01-15T00:00:00.000Z' }
    expect(matchCondition(future, { column: 'scheduled_at', op: 'lte', value: 'now()' }, now)).toBe(false)
  })

  test('a missing column reads as empty and never matches lte against the future', () => {
    // Unset "Scheduled at" reads as due immediately — '' <= any ISO string.
    expect(matchCondition({}, { column: 'Scheduled at', op: 'lte', value: 'now()' }, now)).toBe(true)
    expect(matchCondition({}, { column: 'Scheduled at', op: 'gte', value: 'now()' }, now)).toBe(false)
  })

  test('contains is a case-insensitive substring match', () => {
    const row = { Post: 'Launch Recap: three features' }
    expect(matchCondition(row, { column: 'Post', op: 'contains', value: 'recap' }, now)).toBe(true)
    expect(matchCondition(row, { column: 'Post', op: 'contains', value: 'refunded' }, now)).toBe(false)
  })

  test('matchRow is an AND over all conditions', () => {
    const row = { Status: 'approved', scheduled_at: '2026-11-30T00:00:00.000Z' }
    expect(matchRow(row, [
      { column: 'Status', op: 'eq', value: 'approved' },
      { column: 'scheduled_at', op: 'lte', value: 'now()' },
    ], now)).toBe(true)
    expect(matchRow(row, [
      { column: 'Status', op: 'eq', value: 'approved' },
      { column: 'scheduled_at', op: 'gte', value: 'now()' },
    ], now)).toBe(false)
  })

  test('resolveQueryValue only expands the now() token', () => {
    expect(resolveQueryValue('now()', now)).toBe('2026-12-01T09:00:00.000Z')
    expect(resolveQueryValue('NOW()', now)).toBe('2026-12-01T09:00:00.000Z')
    expect(resolveQueryValue('now() and then', now)).toBe('now() and then')
    expect(resolveQueryValue('approved', now)).toBe('approved')
    expect(resolveQueryValue(42, now)).toBe(42)
  })
})

describe('query executor and wiring', () => {
  test('the data_store executor accepts the query operation', () => {
    const source = read('src/services/data-store-node.ts')
    expect(source).toContain("'get', 'set', 'delete', 'list', 'increment', 'add', 'update', 'find', 'query'")
    expect(source).toContain("operation === 'query'")
    expect(get('data_store')).not.toBeNull()
  })

  test('the ready-row starter queries rows due for publishing (schedule trigger → query → publish → update)', () => {
    const template = WORKFLOW_TEMPLATES.find(item => item.id === 'social-content-calendar')
    expect(template).toBeDefined()
    const query = template!.definition.nodes.find(node => node.id === 'find')
    expect(query?.type).toBe('data_store')
    expect(query?.data.operation).toBe('query')
    expect(query?.data.conditions).toEqual([
      { column: 'Status', op: 'eq', value: 'Ready' },
      { column: 'Scheduled at', op: 'lte', value: 'now()' },
    ])
    const update = template!.definition.nodes.find(node => node.id === 'mark')
    expect(update?.data.operation).toBe('update')
    expect((update?.data.value as Record<string, unknown>).Status).toBe('Posted')
    const start = template!.definition.nodes.find(node => node.id === 'start')
    expect(start?.type).toBe('schedule_trigger')
  })
})
