import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { drainActive } from '@/services/shutdown-drain'

describe('shutdown drain', () => {
  test('nothing running returns at once and aborts nothing', async () => {
    const aborted: string[] = []
    const left = await drainActive(new Set(), (id) => aborted.push(id), 500, 1000)
    expect(left).toEqual([])
    expect(aborted).toEqual([])
  })
  test('work that finishes in the patient window is never aborted', async () => {
    const active = new Set(['a'])
    const aborted: string[] = []
    setTimeout(() => active.delete('a'), 60)
    expect(await drainActive(active, (id) => aborted.push(id), 500, 1000, undefined, 10)).toEqual([])
    expect(aborted).toEqual([])
  })
  test('work still running after the patient window is asked to stop, then releases', async () => {
    const active = new Set(['a', 'b'])
    const aborted: string[] = []
    const left = await drainActive(active, (id) => { aborted.push(id); setTimeout(() => active.delete(id), 30) }, 80, 1000, undefined, 10)
    expect(aborted.sort()).toEqual(['a', 'b'])
    expect(left).toEqual([])
  })
  test('work that ignores the abort is reported and the drain stops at the limit', async () => {
    const active = new Set(['stuck'])
    const t0 = Date.now()
    const left = await drainActive(active, () => {}, 50, 200, undefined, 10)
    expect(left).toEqual(['stuck'])
    expect(Date.now() - t0).toBeLessThan(600)
  })
})

describe('wiring', () => {
  const worker = fs.readFileSync('src/worker.ts', 'utf8')
  test('worker stops intake, drains, then closes the queue, inside the forced exit window', () => {
    const a = worker.indexOf('pauseQueueIntake()')
    const b = worker.indexOf('drainActiveExecutions(')
    const c = worker.indexOf('await closeQueueManager()')
    expect(a).toBeGreaterThan(0)
    expect(b).toBeGreaterThan(a)
    expect(c).toBeGreaterThan(b)
  })
  test('leases are registered after claim and always cleared with the release', () => {
    const src = fs.readFileSync('src/services/execution-worker.ts', 'utf8')
    expect(src).toContain('activeExecutionIds.add(executionId)')
    expect(src.indexOf('activeExecutionIds.delete(executionId)')).toBeLessThan(src.indexOf("rpc('release_execution_lease'"))
  })
  test('the worker service gets a shutdown delay longer than its drain budget', () => {
    const yaml = fs.readFileSync('render.yaml', 'utf8')
    const delay = Number(/maxShutdownDelaySeconds:\s*(\d+)/.exec(yaml)![1])
    const budget = Number(/WORKER_SHUTDOWN_TIMEOUT_MS\s*\n\s*value:\s*"(\d+)"/.exec(yaml)![1])
    expect(delay * 1000).toBeGreaterThan(budget)
  })
})
