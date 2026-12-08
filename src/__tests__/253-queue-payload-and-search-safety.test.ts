import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { boundedInt, sanitizeSearchTerm } from '@/lib/postgrest-search'

describe('PostgREST search sanitiser', () => {
  test('strips .or() filter syntax and LIKE wildcards', () => {
    const t = sanitizeSearchTerm('x%,metadata.not.is.null,name.ilike.(a)"\\_*')
    expect(t).not.toMatch(/[,()"\\%_*]/)
  })
  test('empty / nullish input yields empty string, length is capped', () => {
    expect(sanitizeSearchTerm(null)).toBe('')
    expect(sanitizeSearchTerm(' ,, ')).toBe('')
    expect(sanitizeSearchTerm('a'.repeat(500)).length).toBe(100)
  })
  test('boundedInt rejects NaN/negative/float and clamps', () => {
    expect(boundedInt('abc', 50, 1, 100)).toBe(50)
    expect(boundedInt('-5', 50, 1, 100)).toBe(1)
    expect(boundedInt('9999', 50, 1, 100)).toBe(100)
    expect(boundedInt('1.5', 50, 1, 100)).toBe(50)
    expect(boundedInt(null, 0, 0, 10)).toBe(0)
  })
})

describe('queue payloads carry no trigger data', () => {
  const engine = readFileSync('src/services/execution-engine.ts', 'utf8')
  const worker = readFileSync('src/services/execution-worker.ts', 'utf8')
  test('enqueue payload omits triggerData but routing still uses it', () => {
    const slice = engine.slice(engine.indexOf('await enqueue(executionQueueFor('), engine.indexOf('{ jobId: id })'))
    expect(slice).toContain('executionQueueFor(params.triggeredBy, safeTriggerData)')
    expect(slice).not.toMatch(/\n\s+triggerData:/)
  })
  test('worker job objects omit triggerData and do not read it from the job', () => {
    expect(worker).not.toContain('job.data.triggerData')
    expect(worker).not.toMatch(/jobData = \{[^}]*triggerData[,:]/s)
  })
})

describe('search call sites use the sanitiser', () => {
  test('contacts route', () => {
    expect(readFileSync('src/app/api/v1/contacts/route.ts', 'utf8')).toContain('sanitizeSearchTerm(')
  })
})

describe('SDK node package search is sanitised', () => {
  test('route and service both clean the term before .or()', () => {
    for (const f of ['src/app/api/v1/sdk-node-packages/route.ts', 'src/services/sdk-node-packages.ts']) {
      const src = readFileSync(f, 'utf8')
      expect(src).toContain('sanitizeSearchTerm(')
      expect(src).not.toMatch(/\.or\(`[^`]*\$\{(params|pagination)\.search\}/)
    }
  })
})
