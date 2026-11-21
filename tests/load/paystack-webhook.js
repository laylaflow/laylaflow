/**
 * k6 load test — Paystack webhook handler.
 *
 * Tests the Paystack webhook endpoint's ability to handle concurrent
 * subscription events. Sends signed payloads that mimic real Paystack
 * webhooks (charge.success, subscription.create).
 *
 * Requires PAYSTACK_SECRET_KEY env var (same key used by the server
 * for signature verification). The test generates valid HMAC-SHA512
 * signatures so the server accepts the payloads.
 *
 * Run with:
 *   k6 run tests/load/paystack-webhook.js -e PAYSTACK_SECRET_KEY=sk_test_xxx
 *
 * Strictly additive: standalone files in tests/load/. No codebase changes.
 */

import http from 'k6/http'
import crypto from 'k6/crypto'
import { check, sleep } from 'k6'
import { Rate, Trend } from 'k6/metrics'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const SECRET_KEY = __ENV.PAYSTACK_SECRET_KEY || ''

const errorRate = new Rate('paystack_webhook_errors')
const paystackLatency = new Trend('paystack_webhook_latency')

export const options = {
  stages: [
    { duration: '30s', target: 5 },     // ramp to 5 VUs
    { duration: '2m', target: 5 },       // hold at 5 VUs
    { duration: '30s', target: 20 },    // ramp to 20 VUs
    { duration: '1m', target: 20 },      // hold at 20 VUs
    { duration: '30s', target: 0 },     // ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    paystack_webhook_errors: ['rate<0.05'],
  },
}

export default function () {
  if (!SECRET_KEY) {
    console.warn('PAYSTACK_SECRET_KEY not set — skipping test')
    return
  }

  const payload = JSON.stringify({
    event: 'charge.success',
    data: {
      reference: `k6_test_${Date.now()}_${__ITER}`,
      amount: 2000,
      currency: 'USD',
      customer: {
        customer_code: 'CUS_k6test',
        email: 'k6-test@laylaflow.local',
      },
      metadata: {
        org_id: 'org-k6-load-test',
        plan: 'pro',
      },
      plan: { plan_code: __ENV.PAYSTACK_PRO_PLAN_CODE || 'PLN_test' },
      created_at: new Date().toISOString(),
      paid_at: new Date().toISOString(),
    },
  })

  // Generate the HMAC-SHA512 signature (same as Paystack sends).
  const signature = crypto.hmac('sha512', SECRET_KEY, payload, 'hex')

  const headers = {
    'Content-Type': 'application/json',
    'x-paystack-signature': signature,
  }

  const res = http.post(
    `${BASE_URL}/api/v1/billing/paystack/webhook`,
    payload,
    { headers },
  )

  paystackLatency.add(res.timings.duration)
  check(res, {
    'paystack webhook accepted (200)': (r) => r.status === 200,
  }) || errorRate.add(1)

  sleep(0.5)
}
