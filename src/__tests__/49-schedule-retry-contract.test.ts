import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('durable scheduled occurrence retry', () => {
  test('transient scheduling errors do not advance or clear the claimed occurrence', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const catchAt = worker.indexOf("logger.error({ scheduleId, scheduledFor, claimToken, error: scheduleError }, 'Scheduled workflow failed; preserving occurrence for claim-timeout retry')")
    expect(catchAt).toBeGreaterThan(-1)
    const catchStart = worker.lastIndexOf('} catch (scheduleError) {', catchAt)
    const catchEnd = worker.indexOf('\n    }\n  }', catchAt)
    expect(catchStart).toBeGreaterThan(-1)
    expect(catchEnd).toBeGreaterThan(catchStart)
    const catchBody = worker.slice(catchStart, catchEnd)
    expect(catchBody).not.toContain('next_run_at: next.toISOString()')
    expect(catchBody).not.toContain('schedule_claim_token: null')
    expect(catchBody).toContain('preserving occurrence for claim-timeout retry')
  })
})
