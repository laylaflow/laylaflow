// Self-healing queue: automatic bounded replay of dead-lettered executions
// that never started (migration 0232, src/services/dead-letter-auto-replay.ts).
import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_AUTO_REPLAY_MAX,
  DEFAULT_AUTO_REPLAY_BASE_BACKOFF_SECONDS,
  autoReplayMax,
  autoReplayBaseBackoffSeconds,
  isDeadLetterAutoReplayEnabled,
  autoReplayDeadLetters,
  __resetAutoReplayForTests,
} from '@/services/dead-letter-auto-replay'
import { supabaseAdmin } from '@/lib/db'

const root = process.cwd()
const migrationSource = fs.readFileSync(path.join(root, 'supabase/migrations/0232_dead_letter_auto_replay.sql'), 'utf8')
const workerSource = fs.readFileSync(path.join(root, 'src/services/execution-worker.ts'), 'utf8')

const ENV_KEYS = ['DEAD_LETTER_AUTO_REPLAY_ENABLED', 'DEAD_LETTER_AUTO_REPLAY_MAX', 'DEAD_LETTER_AUTO_REPLAY_BACKOFF_SECONDS']
const savedEnv: Record<string, string | undefined> = {}
const realRpc = supabaseAdmin.rpc.bind(supabaseAdmin)

beforeEach(() => {
  for (const key of ENV_KEYS) { savedEnv[key] = process.env[key]; delete process.env[key] }
  __resetAutoReplayForTests()
})
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = realRpc
})

function stubRpc(impl: (fn: string, args: Record<string, unknown>) => unknown) {
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = async (fn: string, args: Record<string, unknown>) => impl(fn, args)
}

describe('auto-replay settings', () => {
  test('defaults', () => {
    expect(isDeadLetterAutoReplayEnabled()).toBe(true)
    expect(autoReplayMax()).toBe(DEFAULT_AUTO_REPLAY_MAX)
    expect(autoReplayBaseBackoffSeconds()).toBe(DEFAULT_AUTO_REPLAY_BASE_BACKOFF_SECONDS)
  })

  test('explicit off switch', () => {
    for (const value of ['false', '0', 'off', 'NO']) {
      process.env.DEAD_LETTER_AUTO_REPLAY_ENABLED = value
      expect(isDeadLetterAutoReplayEnabled()).toBe(false)
    }
  })

  test('invalid numbers fall back; zero max is allowed', () => {
    process.env.DEAD_LETTER_AUTO_REPLAY_MAX = 'abc'
    expect(autoReplayMax()).toBe(DEFAULT_AUTO_REPLAY_MAX)
    process.env.DEAD_LETTER_AUTO_REPLAY_MAX = '99'
    expect(autoReplayMax()).toBe(DEFAULT_AUTO_REPLAY_MAX)
    process.env.DEAD_LETTER_AUTO_REPLAY_MAX = '0'
    expect(autoReplayMax()).toBe(0)
    process.env.DEAD_LETTER_AUTO_REPLAY_BACKOFF_SECONDS = '5'
    expect(autoReplayBaseBackoffSeconds()).toBe(DEFAULT_AUTO_REPLAY_BASE_BACKOFF_SECONDS)
  })
})

describe('autoReplayDeadLetters', () => {
  test('passes the configured limits to the RPC and reports replayed ids', async () => {
    process.env.DEAD_LETTER_AUTO_REPLAY_MAX = '2'
    process.env.DEAD_LETTER_AUTO_REPLAY_BACKOFF_SECONDS = '60'
    let seen: { fn: string; args: Record<string, unknown> } | null = null
    stubRpc((fn, args) => {
      seen = { fn, args }
      return { data: [{ id: 'exec_a', replay_number: 1 }, { id: 'exec_b', replay_number: 2 }], error: null }
    })
    const result = await autoReplayDeadLetters()
    expect(result).toEqual({ replayed: 2, executionIds: ['exec_a', 'exec_b'] })
    expect(seen!.fn).toBe('auto_replay_dead_letters')
    expect(seen!.args.p_max_replays).toBe(2)
    expect(seen!.args.p_base_backoff_seconds).toBe(60)
    expect(seen!.args.p_limit).toBe(25)
  })

  test('disabled sweep never calls the database', async () => {
    process.env.DEAD_LETTER_AUTO_REPLAY_ENABLED = 'false'
    let calls = 0
    stubRpc(() => { calls += 1; return { data: [], error: null } })
    expect(await autoReplayDeadLetters()).toEqual({ replayed: 0, executionIds: [] })
    expect(calls).toBe(0)
  })

  test('an RPC error is swallowed and reports zero', async () => {
    stubRpc(() => ({ data: null, error: { message: 'boom' } }))
    expect(await autoReplayDeadLetters()).toEqual({ replayed: 0, executionIds: [] })
  })

  test('a thrown error is swallowed and the guard is released', async () => {
    stubRpc(() => { throw new Error('network down') })
    expect(await autoReplayDeadLetters()).toEqual({ replayed: 0, executionIds: [] })
    stubRpc(() => ({ data: [{ id: 'exec_c', replay_number: 1 }], error: null }))
    expect((await autoReplayDeadLetters()).replayed).toBe(1)
  })

  test('malformed rows are ignored', async () => {
    stubRpc(() => ({ data: [{ id: 42 }, null, { id: '' }, { id: 'exec_ok' }], error: null }))
    expect((await autoReplayDeadLetters()).executionIds).toEqual(['exec_ok'])
  })

  test('overlapping calls in one process are skipped', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    stubRpc(async () => { calls += 1; await gate; return { data: [{ id: 'exec_d' }], error: null } })
    const first = autoReplayDeadLetters()
    const second = await autoReplayDeadLetters()
    expect(second.replayed).toBe(0)
    release()
    expect((await first).replayed).toBe(1)
    expect(calls).toBe(1)
  })
})

describe('migration 0232 contract', () => {
  test('adds the bookkeeping columns', () => {
    expect(migrationSource).toContain('dead_letter_auto_replays integer not null default 0')
    expect(migrationSource).toContain('dead_letter_last_replay_at timestamptz')
  })

  test('only replays never-started queue_republish_limit rows with no node executions', () => {
    expect(migrationSource).toContain("e.dead_letter_reason = 'queue_republish_limit'")
    expect(migrationSource).toContain('e.started_at is null')
    expect(migrationSource).toContain('from public.node_executions n where n.execution_id = e.id')
  })

  test('is bounded, backed off, locked and service-role only', () => {
    expect(migrationSource).toContain('e.dead_letter_auto_replays < p_max_replays')
    expect(migrationSource).toContain('least(p_base_backoff_seconds * power(2, e.dead_letter_auto_replays), 3600)')
    expect(migrationSource).toContain('for update of e skip locked')
    expect(migrationSource).toContain("auth.role(), '') <> 'service_role'")
    expect(migrationSource).toContain('revoke all on function public.auto_replay_dead_letters(integer, integer, integer) from public, anon, authenticated')
    expect(migrationSource).toContain('grant execute on function public.auto_replay_dead_letters(integer, integer, integer) to service_role')
  })

  test('returns the row to pending and clears dead-letter state', () => {
    expect(migrationSource).toContain("set status = 'pending'")
    expect(migrationSource).toContain('dead_letter_reason = null')
    expect(migrationSource).toContain('queue_republish_count = 0')
  })
})

describe('worker wiring', () => {
  test('the recovery timer replays dead letters before republishing pending rows', () => {
    expect(workerSource).toContain("import { autoReplayDeadLetters } from './dead-letter-auto-replay'")
    expect(workerSource).toContain('void autoReplayDeadLetters().finally(() => recoverPendingExecutions())')
  })
})
