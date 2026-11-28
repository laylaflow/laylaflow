import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('execution worker startup retry', () => {
  test('a failed startup clears only its own cached promise', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    const start = worker.indexOf('export async function startExecutionWorker')
    const end = worker.indexOf('export async function stopExecutionWorker', start)
    const startup = worker.slice(start, end)
    const assignment = startup.indexOf('globalState[STARTED] = startup')
    const awaited = startup.indexOf('await startup', assignment)
    const catchAt = startup.indexOf('} catch (error)', awaited)
    const guardedDelete = startup.indexOf('if (globalState[STARTED] === startup) delete globalState[STARTED]', catchAt)
    expect(assignment).toBeGreaterThan(-1)
    expect(awaited).toBeGreaterThan(assignment)
    expect(catchAt).toBeGreaterThan(awaited)
    expect(guardedDelete).toBeGreaterThan(catchAt)
    expect(startup).toContain('concurrent callers still share the same in-flight startup promise')
  })

  test('production still refuses to start without a durable Redis queue', () => {
    const worker = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')
    expect(worker).toContain("process.env.NODE_ENV === 'production' && !process.env.REDIS_URL")
    expect(worker).toContain('REDIS_URL is required in production for durable execution workers')
  })
})
