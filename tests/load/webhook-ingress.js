/**
 * k6 load test — webhook ingress throughput.
 *
 * Tests the FlowPilot webhook ingress endpoint's ability to handle
 * concurrent incoming webhooks (the heaviest write path — each webhook
 * may trigger a workflow execution).
 *
 * This test does NOT require auth — the webhook endpoint is public.
 * It requires a valid webhook ID configured via WEBHOOK_ID env var.
 *
 * Run with:
 *   k6 run tests/load/webhook-ingress.js -e WEBHOOK_ID=wh_xxx -e WEBHOOK_SECRET=xxx
 *
 * Strictly additive: standalone files in tests/load/. No codebase changes.
 */

import http from 'k6/http'
import { check, sleep } from 'k6'
import { Rate, Trend } from 'k6/metrics'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const WEBHOOK_ID = __ENV.WEBHOOK_ID || ''
const WEBHOOK_SECRET = __ENV.WEBHOOK_SECRET || ''

const errorRate = new Rate('webhook_errors')
const webhookLatency = new Trend('webhook_latency')

export const options = {
  stages: [
    { duration: '30s', target: 10 },   // ramp to 10 VUs
    { duration: '2m', target: 10 },     // hold at 10 VUs for 2 min
    { duration: '30s', target: 30 },   // ramp to 30 VUs
    { duration: '2m', target: 30 },     // hold at 30 VUs for 2 min
    { duration: '30s', target: 0 },    // ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<2000', 'p(99)<5000'],  // webhooks may queue
    webhook_errors: ['rate<0.1'],                       // < 10% error rate
  },
}

export default function () {
  if (!WEBHOOK_ID) {
    console.warn('WEBHOOK_ID not set — skipping webhook test')
    return
  }

  const payload = JSON.stringify({
    event: 'load_test',
    data: {
      timestamp: Date.now(),
      message: 'k6 load test webhook',
      sequence: __ITER,
    },
  })

  const headers = {
    'Content-Type': 'application/json',
    ...(WEBHOOK_SECRET ? { 'X-Webhook-Signature': WEBHOOK_SECRET } : {}),
  }

  const res = http.post(
    `${BASE_URL}/api/webhooks/${WEBHOOK_ID}`,
    payload,
    { headers },
  )

  webhookLatency.add(res.timings.duration)
  check(res, {
    'webhook accepted (200/202)': (r) => r.status === 200 || r.status === 202,
  }) || errorRate.add(1)

  sleep(0.2)  // 5 requests per VU per second
}
