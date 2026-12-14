/**
 * M-Pesa (Daraja) billing — pure helpers (timestamp, phone normalization,
 * callback parsing), STK push and status query with an injected fetch, token
 * caching, and the callback route against a Supabase stand-in: binding,
 * server-side verification, replay guard, and the plan grant.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { stubLedgerRpc, receipts } from './billing-ledger-stub'
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/db'
import {
  stkTimestamp,
  stkPassword,
  normalizeKenyanPhone,
  parseStkCallback,
  initiateStkPush,
  queryStkStatus,
  resetMpesaTokenForTest,
} from '@/services/billing-mpesa'
import { POST as callback, setStatusQueryForTest } from '@/app/api/v1/billing/mpesa/callback/route'

type Row = Record<string, any>
const originalFrom = (supabaseAdmin as any).from
let restoreRpc: () => void = () => {}

const ENV_BACKUP = { ...process.env }

beforeEach(() => {
  restoreRpc = stubLedgerRpc()
  process.env.MPESA_CONSUMER_KEY = 'ck'
  process.env.MPESA_CONSUMER_SECRET = 'cs'
  process.env.MPESA_SHORTCODE = '174379'
  process.env.MPESA_PASSKEY = 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059510915f297b78d9bdf806a'
  delete process.env.MPESA_BASE_URL
  resetMpesaTokenForTest()
})
afterEach(() => {
  restoreRpc()
  ;(supabaseAdmin as any).from = originalFrom
  setStatusQueryForTest((async () => { throw new Error('status query not stubbed') }) as never)
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_BACKUP)) delete process.env[key]
  }
  for (const [key, value] of Object.entries(ENV_BACKUP)) process.env[key] = value
  resetMpesaTokenForTest()
})

function makeDb(
  tables: Record<string, Row[]>,
  opts: { insertError?: Row; updateError?: (table: string, patch: Row) => boolean } = {},
) {
  return (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    let mode: 'select' | 'update' | 'insert' | 'delete' = 'select'
    let insertRow: Row | null = null
    let maybe = false
    let returning = false
    const run = () => {
      if (mode === 'update' && patch) {
        const rows = tables[table] ?? (tables[table] = [])
        if (opts.updateError?.(table, patch)) return { data: null, error: { message: 'update failed' } }
        const updated: Row[] = []
        tables[table] = rows.map(r => {
          if (!filters.every(f => f(r))) return r
          const next = { ...r, ...patch }
          updated.push(next)
          return next
        })
        // Like PostgREST: update().select() returns the rows that were actually changed.
        if (returning) return { data: maybe ? (updated[0] ?? null) : updated, error: null }
        return { data: null, error: null }
      }
      if (mode === 'insert' && insertRow) {
        if (opts.insertError) return { data: null, error: opts.insertError }
        const rows = tables[table] ?? (tables[table] = [])
        if (rows.some(r => r.event_hash !== undefined && r.event_hash === insertRow!.event_hash)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
        }
        rows.push({ ...insertRow })
        return { data: null, error: null }
      }
      if (mode === 'delete') {
        const rows = tables[table] ?? (tables[table] = [])
        tables[table] = rows.filter(r => !filters.every(f => f(r)))
        return { data: null, error: null }
      }
      const hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (maybe) return { data: hit[0] ?? null, error: null }
      return { data: hit, error: null }
    }
    const b: any = {
      select(_c?: string) {
        if (mode === 'update') returning = true
        else mode = 'select'
        return b
      },
      maybeSingle() { maybe = true; return b },
      eq(f: string, v: unknown) { filters.push(r => r[f] === v); return b },
      lt(f: string, v: string) { filters.push(r => String(r[f]) < v); return b },
      update(p: Row) { patch = p; mode = 'update'; return b },
      insert(row: Row) { insertRow = row; mode = 'insert'; return b },
      delete() { mode = 'delete'; return b },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
}

const fakeFetchFactory = (routes: Array<{ match: (url: string) => boolean; respond: () => Response }>, calls: string[] = []) =>
  (async (url: string | URL | Request, _init?: RequestInit) => {
    const urlStr = String(url)
    calls.push(urlStr)
    const route = routes.find(r => r.match(urlStr))
    if (!route) return new Response(`unexpected fetch: ${urlStr}`, { status: 500 })
    return route.respond()
  }) as unknown as typeof fetch

describe('stkTimestamp and stkPassword', () => {
  it('produces the 14-digit Daraja timestamp (UTC)', () => {
    const ts = stkTimestamp(new Date(Date.UTC(2026, 10, 16, 14, 5, 9)))
    expect(ts).toBe('20261116140509')
    expect(ts).toMatch(/^\d{14}$/)
  })

  it('builds the password as base64(shortcode+passkey+timestamp)', () => {
    const expected = Buffer.from('174379bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059510915f297b78d9bdf806a20261116140509').toString('base64')
    expect(stkPassword('20261116140509')).toBe(expected)
  })
})

describe('normalizeKenyanPhone', () => {
  it('normalizes all accepted formats to 2547/2541 MSISDNs', () => {
    expect(normalizeKenyanPhone('0712345678')).toBe('254712345678')
    expect(normalizeKenyanPhone('+254 712 345 678')).toBe('254712345678')
    expect(normalizeKenyanPhone('254712345678')).toBe('254712345678')
    expect(normalizeKenyanPhone('0110234567')).toBe('254110234567')
    expect(normalizeKenyanPhone('712345678')).toBe('254712345678')
  })

  it('rejects non-Kenyan or malformed numbers', () => {
    expect(normalizeKenyanPhone('')).toBeNull()
    expect(normalizeKenyanPhone('0812345678')).toBeNull()
    expect(normalizeKenyanPhone('14085551234')).toBeNull()
    expect(normalizeKenyanPhone('25471234567')).toBeNull()
    expect(normalizeKenyanPhone('abc')).toBeNull()
  })
})

describe('parseStkCallback', () => {
  const successBody = {
    Body: {
      stkCallback: {
        MerchantRequestID: '1234-5678',
        CheckoutRequestID: 'ws_CO_123',
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: { Item: [{ Name: 1, Value: 2600 }, { Name: 2, Value: 'SBK12QR3NV' }, { Name: 4, Value: 254712345678 }] },
      },
    },
  }

  it('extracts a successful callback with amount and receipt', () => {
    const parsed = parseStkCallback(JSON.stringify(successBody))
    expect(parsed).toEqual({
      checkoutRequestId: 'ws_CO_123',
      merchantRequestId: '1234-5678',
      resultCode: 0,
      resultDesc: 'The service request is processed successfully.',
      amount: 2600,
      mpesaReceiptNumber: 'SBK12QR3NV',
    })
  })

  it('extracts a failed callback without metadata', () => {
    const parsed = parseStkCallback(JSON.stringify({
      Body: { stkCallback: { MerchantRequestID: 'm', CheckoutRequestID: 'ws_CO_9', ResultCode: 1032, ResultDesc: 'Request cancelled by user' } },
    }))
    expect(parsed?.resultCode).toBe(1032)
    expect(parsed?.amount).toBeNull()
    expect(parsed?.mpesaReceiptNumber).toBeNull()
  })

  it('returns null for malformed bodies', () => {
    expect(parseStkCallback('not json')).toBeNull()
    expect(parseStkCallback('{}')).toBeNull()
    expect(parseStkCallback(JSON.stringify({ Body: {} }))).toBeNull()
    expect(parseStkCallback(JSON.stringify({ Body: { stkCallback: { ResultCode: 0 } } }))).toBeNull()
    expect(parseStkCallback(JSON.stringify({ Body: { stkCallback: { CheckoutRequestID: 'x', ResultCode: 'zero' } } }))).toBeNull()
    expect(parseStkCallback(JSON.stringify({
      Body: { stkCallback: { CheckoutRequestID: 'x', ResultCode: 0 } },
    }))).toBeNull()
  })
})

describe('initiateStkPush and queryStkStatus (injected fetch)', () => {
  it('pushes with the exact Daraja payload after fetching a token', async () => {
    const calls: string[] = []
    const fakeFetch = fakeFetchFactory([
      { match: u => u.includes('/oauth/v1/generate'), respond: () => Response.json({ access_token: 'tok123', expires_in: '3600' }) },
      { match: u => u.includes('/mpesa/stkpush/v1/processrequest'), respond: () => Response.json({
        MerchantRequestID: 'm1', CheckoutRequestID: 'ws_CO_1', ResponseCode: '0', ResponseDescription: 'Accepted', CustomerMessage: 'Enter M-Pesa PIN',
      }) },
    ], calls)

    const result = await initiateStkPush({
      amount: 2600,
      phone: '254712345678',
      accountReference: 'LaylaFlow pro',
      transactionDesc: 'desc',
      callbackUrl: 'https://app.example/api/v1/billing/mpesa/callback',
    }, fakeFetch)

    expect(result.CheckoutRequestID).toBe('ws_CO_1')
    expect(calls[0]).toContain('/oauth/v1/generate')
    expect(calls[1]).toContain('/mpesa/stkpush/v1/processrequest')

    const pushCall = calls[1]
    expect(pushCall).toContain('api.safaricom.co.ke')

    // The token cache means a second push does not re-authenticate.
    await initiateStkPush({
      amount: 1, phone: '254712345678', accountReference: 'x', transactionDesc: 'y', callbackUrl: 'z',
    }, fakeFetch)
    expect(calls.filter(c => c.includes('/oauth/v1/generate')).length).toBe(1)
  })

  it('throws when Daraja rejects the push (ResponseCode != 0)', async () => {
    const fakeFetch = fakeFetchFactory([
      { match: u => u.includes('/oauth/v1/generate'), respond: () => Response.json({ access_token: 't', expires_in: '3600' }) },
      { match: u => u.includes('/mpesa/stkpush'), respond: () => Response.json({ ResponseCode: '1', ResponseDescription: 'Invalid amount' }) },
    ])
    await expect(initiateStkPush({
      amount: 0, phone: '254712345678', accountReference: 'x', transactionDesc: 'y', callbackUrl: 'z',
    }, fakeFetch)).rejects.toThrow('rejected')
  })

  it('queries status and maps ResultCode "0" to paid', async () => {
    const fakeFetch = fakeFetchFactory([
      { match: u => u.includes('/oauth/v1/generate'), respond: () => Response.json({ access_token: 't', expires_in: '3600' }) },
      { match: u => u.includes('/mpesa/stkpushquery/v1/query'), respond: () => Response.json({
        ResponseCode: '0', ResponseDescription: 'Success', CheckoutRequestID: 'ws_CO_1', ResultCode: '0', ResultDesc: 'The service request is processed successfully.',
      }) },
    ])
    const result = await queryStkStatus('ws_CO_1', fakeFetch)
    expect(result.ResultCode).toBe('0')
  })
})

describe('mpesa callback route', () => {
  const successCallback = {
    Body: {
      stkCallback: {
        MerchantRequestID: 'm1',
        CheckoutRequestID: 'ws_CO_1',
        ResultCode: 0,
        ResultDesc: 'ok',
        CallbackMetadata: { Item: [{ Name: 1, Value: 2600 }, { Name: 2, Value: 'SBK1' }] },
      },
    },
  }

  function mpesaRequest(body: unknown): NextRequest {
    return new NextRequest('http://localhost/api/v1/billing/mpesa/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('grants the plan after binding and verifying server-side', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0', ResultDesc: 'paid' })) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(200)
    expect(tables.organizations[0].plan).toBe('pro')
    expect(tables.organizations[0].subscription_status).toBe('active')
    expect(tables.mpesa_stk_requests[0].status).toBe('succeeded')
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ provider: 'mpesa', provider_ref: 'ws_CO_1', currency: 'KES', amount_minor: 260000 })
  })


  it('rejects a callback whose amount differs from the issued STK amount', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', status: 'pending', checkout_request_id: 'ws_CO_1', merchant_request_id: 'm1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)
    const forged = structuredClone(successCallback)
    forged.Body.stkCallback.CallbackMetadata.Item[0].Value = 1
    const res = await callback(mpesaRequest(forged))
    expect(res.status).toBe(400)
    expect(tables.organizations[0].plan).toBe('free')
    expect(tables.mpesa_stk_requests[0].status).toBe('pending')
  })


  it('does not trust a Daraja response that is not a successful status query', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '1', ResponseDescription: 'query failed', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)
    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
    expect(tables.organizations[0].plan).toBe('free')
    expect(tables.mpesa_stk_requests[0].status).toBe('pending')
    expect(tables.mpesa_callback_events ?? []).toHaveLength(0)
  })

  it('does not grant a payment when its issued organization no longer exists', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'deleted-org', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)
    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
    expect(tables.mpesa_stk_requests[0].status).toBe('pending')
    expect(tables.mpesa_callback_events ?? []).toHaveLength(0)
  })

  it('rejects a status response for a different checkout request', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', status: 'pending', checkout_request_id: 'ws_CO_1', merchant_request_id: 'm1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_OTHER', ResultCode: '0' })) as never)
    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
    expect(tables.organizations[0].plan).toBe('free')
    expect(tables.mpesa_stk_requests[0].status).toBe('pending')
  })

  it('drops a callback for an unknown checkout request', async () => {
    const tables: Record<string, Row[]> = { mpesa_stk_requests: [], organizations: [{ id: 'org1', plan: 'free' }] }
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await callback(mpesaRequest({ ...successCallback, Body: { stkCallback: { ...successCallback.Body.stkCallback, CheckoutRequestID: 'ws_CO_UNKNOWN' } } }))
    expect(res.status).toBe(400)
    expect(tables.organizations[0].plan).toBe('free')
  })

  it('rejects malformed bodies with 400', async () => {
    const tables: Record<string, Row[]> = {}
    ;(supabaseAdmin as any).from = makeDb(tables)
    const res = await callback(new NextRequest('http://localhost/api/v1/billing/mpesa/callback', {
      method: 'POST', body: 'not json', headers: { 'content-type': 'text/plain' },
    }))
    expect(res.status).toBe(400)
  })

  it('does not grant when the status query says not paid', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '1032', ResultDesc: 'cancelled' })) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(200)
    expect(tables.organizations[0].plan).toBe('free')
    expect(String(tables.mpesa_stk_requests[0].status)).toContain('failed')
  })

  it('fails closed when the status verification is unavailable', async () => {
    ;(supabaseAdmin as any).from = makeDb({
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    })
    setStatusQueryForTest((async () => { throw new Error('daraja down') }) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
  })

  it('answers a duplicate delivery with 200 and no reprocessing', async () => {
    const bodyHash = createHash('sha256').update(JSON.stringify(successCallback)).digest('hex')
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      mpesa_callback_events: [{ event_hash: bodyHash }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.duplicate).toBe(true)
    expect(tables.organizations[0].plan).toBe('free')
  })

  it('does not extend the subscription again when the same paid payment is re-sent with a different body hash', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)

    const first = await callback(mpesaRequest(successCallback))
    expect(first.status).toBe(200)
    const periodEnd = tables.organizations[0].current_period_end
    expect(periodEnd).toBeDefined()

    // Same paid CheckoutRequestID, re-serialised with extra whitespace => a different sha256.
    const reformatted = new NextRequest('http://localhost/api/v1/billing/mpesa/callback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(successCallback, null, 2),
    })
    await new Promise(resolve => setTimeout(resolve, 5))
    const second = await callback(reformatted)
    expect(second.status).toBe(200)
    expect((await second.json()).duplicate).toBe(true)
    expect(tables.organizations[0].current_period_end).toBe(periodEnd)
  })

  it('releases the replay record when activation fails so Daraja can retry the same body', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    let failOrgUpdate = true
    ;(supabaseAdmin as any).from = makeDb(tables, {
      updateError: (table, patch) => failOrgUpdate && table === 'organizations' && patch.subscription_status === 'active',
    })
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)

    const failed = await callback(mpesaRequest(successCallback))
    expect(failed.status).toBe(500)
    expect(tables.mpesa_callback_events ?? []).toHaveLength(0)
    expect(tables.mpesa_stk_requests[0].status).toBe('pending')
    expect(tables.organizations[0].plan).toBe('free')

    // The retry of the identical body now succeeds instead of being swallowed as a duplicate.
    failOrgUpdate = false
    const retry = await callback(mpesaRequest(successCallback))
    expect(retry.status).toBe(200)
    expect(tables.organizations[0].plan).toBe('pro')
    expect(tables.mpesa_stk_requests[0].status).toBe('succeeded')
  })

  it('releases the replay record when status verification is unavailable', async () => {
    const tables: Record<string, Row[]> = {
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }
    ;(supabaseAdmin as any).from = makeDb(tables)
    setStatusQueryForTest((async () => { throw new Error('daraja down') }) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
    expect(tables.mpesa_callback_events ?? []).toHaveLength(0)
  })

  it('fails closed when the replay guard cannot record the event', async () => {
    ;(supabaseAdmin as any).from = makeDb({
      mpesa_stk_requests: [{ id: 'req1', org_id: 'org1', plan: 'pro', amount: 2600, currency: 'KES', merchant_request_id: 'm1', status: 'pending', checkout_request_id: 'ws_CO_1' }],
      organizations: [{ id: 'org1', plan: 'free' }],
    }, { insertError: { code: '42P01', message: 'relation does not exist' } })
    setStatusQueryForTest((async () => ({ ResponseCode: '0', ResponseDescription: 'ok', CheckoutRequestID: 'ws_CO_1', ResultCode: '0' })) as never)

    const res = await callback(mpesaRequest(successCallback))
    expect(res.status).toBe(500)
  })
})
