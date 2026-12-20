/**
 * Exactly-once guard for the http_request step's writes (POST, PUT, PATCH, DELETE).
 *
 * Confirms:
 *   - A repeat of a write already recorded in the run returns the stored result and never sends.
 *   - A write whose earlier attempt has no recorded answer (in_flight) is refused, not sent again.
 *   - If the ledger cannot verify the write, it is not sent.
 *   - A blocked target is recorded as failed (nothing was sent), so a later try may send it.
 *   - An outcome-unknown write leaves its claim in_flight, so a replay cannot claim and resend it.
 *   - Reads are never guarded.
 *
 * Every case here returns before any network request, so no provider is contacted.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { runGuardedProviderWrite, type GuardLedger } from '@/services/node-executors/guarded-provider-write'
import { createHttpRequestExecutor } from '@/services/node-executors/http'
import type { NodeExecutorInput } from '@/services/node-executors/types'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

type Claim = { state: 'claimed'; claimToken: string } | { state: 'done'; result: Record<string, unknown> | null } | { state: 'in_flight' }

function fakeLedger(claim: Claim | 'throw') {
  const claims: string[] = []
  const finishes: Array<{ status: string; errorCode?: string; result?: Record<string, unknown> | null }> = []
  const ledger = {
    claim: async (ref: { operation: string }) => {
      claims.push(ref.operation)
      if (claim === 'throw') throw new Error('ledger unreachable')
      return claim
    },
    finish: async (_ref: unknown, outcome: { status: string; errorCode?: string; result?: Record<string, unknown> | null }) => {
      finishes.push(outcome)
    },
  } as unknown as GuardLedger
  return { ledger, claims, finishes }
}

function nodeInput(method: string, url: string): NodeExecutorInput {
  return {
    node: { id: 'h1', type: 'http_request', data: { url, method } },
    context: {},
    executionId: 'exec-1',
    nodeExecutionId: 'node-exec-1',
    orgId: 'org-1',
  }
}

describe('http_request writes go through the exactly-once guard', () => {
  it('returns the stored result for a write already recorded in this run, without sending', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'done', result: { status: 201 } })
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('POST', 'https://example.com/orders'))
    expect(out.output).toMatchObject({ status: 201, externalWrite: { alreadySent: true, resultStored: true } })
    expect(out.error).toBeUndefined()
    expect(finishes).toEqual([])
  })

  it('refuses a write whose earlier attempt never recorded an answer', async () => {
    const { ledger } = fakeLedger({ state: 'in_flight' })
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('PUT', 'https://example.com/orders/1'))
    expect(out.error?.code).toBe('EXTERNAL_WRITE_OUTCOME_UNKNOWN')
    expect(out.error?.retryable).toBe(false)
  })

  it('does not send when the ledger cannot verify the write', async () => {
    const { ledger } = fakeLedger('throw')
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('PATCH', 'https://example.com/orders/1'))
    expect(out.error?.code).toBe('EXTERNAL_WRITE_GUARD_UNAVAILABLE')
    expect(out.error?.retryable).toBe(false)
  })

  it('records a blocked target as failed, so a later try is allowed', async () => {
    const { ledger, claims, finishes } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('DELETE', 'http://127.0.0.1/orders/1'))
    expect(out.error?.code).toBe('UNSAFE_URL')
    expect(claims).toEqual(['DELETE'])
    expect(finishes).toEqual([{ status: 'failed', errorCode: 'UNSAFE_URL' }])
  })

  it('records a successful write as done when the provider returns a non-JSON 2xx body', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    globalThis.fetch = (async () => new Response('accepted', { status: 200, headers: { 'content-type': 'text/plain' } })) as unknown as typeof fetch
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('POST', 'http://93.184.216.34/orders'))
    expect(out.error).toBeUndefined()
    expect(out.output).toMatchObject({ status: 200, data: 'accepted' })
    // The guard stores the provider's acknowledged result, so a later duplicate can return it instead of sending again.
    expect(finishes).toHaveLength(1)
    expect(finishes[0]).toMatchObject({ status: 'done' })
    expect(finishes[0].result).toMatchObject({ status: 200, data: 'accepted' })
  })

  it('does not guard a read', async () => {
    const { ledger, claims } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const executor = createHttpRequestExecutor({ ledger })
    const out = await executor.execute(nodeInput('GET', 'http://127.0.0.1/orders'))
    expect(out.error?.code).toBe('UNSAFE_URL')
    expect(claims).toEqual([])
  })
})

describe('shared write guard: outcome-unknown errors', () => {
  const base = {
    input: nodeInput('POST', 'https://example.com'),
    integration: 'http_request',
    operation: 'POST',
    credentialId: '',
    payload: { a: 1 },
    guarded: true,
  }

  it('leaves an outcome-unknown write in flight instead of recording it as failed', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    const out = await runGuardedProviderWrite({ ...base, ledger, started: Date.now() }, async () => ({
      error: 'unknown', code: 'PROVIDER_OUTCOME_UNKNOWN', retryable: false,
    }))
    expect('result' in out).toBe(true)
    expect(finishes).toEqual([])
  })

  it('still records an ordinary provider error as failed', async () => {
    const { ledger, finishes } = fakeLedger({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })
    await runGuardedProviderWrite({ ...base, ledger, started: Date.now() }, async () => ({
      error: 'limited', code: 'PROVIDER_RATE_LIMITED', retryable: true,
    }))
    expect(finishes).toEqual([{ status: 'failed', errorCode: 'PROVIDER_RATE_LIMITED' }])
  })
})
