import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { supabaseAdmin } from '@/lib/db'
import { MEMORY_SWEEP_BATCH, MEMORY_SWEEP_MAX_BATCHES, startAgentMemorySweep, stopAgentMemorySweep, sweepExpiredAgentMemory } from '@/services/agent-memory-sweep'

const original = (supabaseAdmin as any).rpc
let calls: Array<{ name: string; args: Record<string, unknown> }> = []
let results: Array<{ data: unknown; error: unknown } | Error> = []
beforeEach(() => {
  calls = []; results = []
  ;(supabaseAdmin as any).rpc = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args })
    const next = results.shift() ?? { data: 0, error: null }
    if (next instanceof Error) throw next
    return next
  }
})
afterEach(() => { stopAgentMemorySweep(); (supabaseAdmin as any).rpc = original })
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

describe('agent memory retention sweep', () => {
  test('one batch when fewer than a full batch is due', async () => {
    results = [{ data: 3, error: null }]
    expect(await sweepExpiredAgentMemory()).toEqual({ erased: 3, failed: false })
    expect(calls).toEqual([{ name: 'purge_expired_agent_memories', args: { p_limit: MEMORY_SWEEP_BATCH } }])
  })
  test('keeps going while batches come back full, and stops at the batch ceiling', async () => {
    results = [{ data: MEMORY_SWEEP_BATCH, error: null }, { data: MEMORY_SWEEP_BATCH, error: null }, { data: 7, error: null }]
    expect((await sweepExpiredAgentMemory()).erased).toBe(MEMORY_SWEEP_BATCH * 2 + 7)
    expect(calls).toHaveLength(3)
    calls = []
    results = Array.from({ length: 50 }, () => ({ data: MEMORY_SWEEP_BATCH, error: null }))
    await sweepExpiredAgentMemory()
    expect(calls).toHaveLength(MEMORY_SWEEP_MAX_BATCHES)
  })
  test('a database error or an exception is reported, never thrown, and stops the sweep', async () => {
    results = [{ data: MEMORY_SWEEP_BATCH, error: null }, { data: null, error: { message: 'boom' } }]
    expect(await sweepExpiredAgentMemory()).toEqual({ erased: MEMORY_SWEEP_BATCH, failed: true })
    results = [new Error('network down')]
    expect((await sweepExpiredAgentMemory()).failed).toBe(true)
  })
  test('an invalid count from the database is a failure, not progress', async () => {
    results = [{ data: -5, error: null }]
    expect((await sweepExpiredAgentMemory()).failed).toBe(true)
    results = [{ data: 'many', error: null }]
    expect((await sweepExpiredAgentMemory()).failed).toBe(true)
  })
  test('two sweeps never overlap in one process', async () => {
    let release: () => void = () => {}
    ;(supabaseAdmin as any).rpc = (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return new Promise(resolve => { release = () => resolve({ data: 0, error: null }) }) }
    const first = sweepExpiredAgentMemory()
    expect(await sweepExpiredAgentMemory()).toEqual({ erased: 0, failed: false })
    release(); await first
    expect(calls).toHaveLength(1)
  })
  test('start is idempotent, runs once at startup, and stop clears the timer', async () => {
    startAgentMemorySweep(); startAgentMemorySweep()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(1)
    stopAgentMemorySweep(); stopAgentMemorySweep()
  })
  test('the worker starts and stops it, and the sweep only logs counts', () => {
    const worker = read('src/worker.ts')
    expect(worker).toContain('startAgentMemorySweep()')
    expect(worker).toContain('stopAgentMemorySweep()')
    const sweep = read('src/services/agent-memory-sweep.ts')
    expect(sweep).toContain("rpc('purge_expired_agent_memories'")
    expect(sweep).not.toMatch(/logger\.\w+\(\{[^}]*content/)
  })
})
