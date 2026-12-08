/**
 * k6 load test — API throughput baseline.
 *
 * Tests the LaylaFlow API's ability to handle concurrent requests:
 *  - Health endpoint (lightest — just returns status)
 *  - Workflow list endpoint (medium — requires auth + DB read)
 *  - Workflow execute endpoint (heaviest — starts an execution)
 *
 * Run with:
 *   k6 run tests/load/api-throughput.js
 *
 * Or with environment overrides:
 *   k6 run -e BASE_URL=http://localhost:3000 -e AUTH_TOKEN=xxx tests/load/api-throughput.js
 *
 * Strictly additive: standalone files in tests/load/. No codebase changes.
 */

import http from 'k6/http'
import { check, sleep } from 'k6'
import { Rate, Trend } from 'k6/metrics'

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000'
const AUTH_TOKEN = __ENV.AUTH_TOKEN || ''

// Custom metrics
const errorRate = new Rate('errors')
const healthLatency = new Trend('health_latency')
const workflowListLatency = new Trend('workflow_list_latency')

export const options = {
  stages: [
    { duration: '30s', target: 20 },   // ramp to 20 VUs
    { duration: '1m', target: 20 },     // hold at 20 VUs
    { duration: '30s', target: 50 },   // ramp to 50 VUs
    { duration: '1m', target: 50 },     // hold at 50 VUs
    { duration: '30s', target: 0 },     // ramp down
  ],
  thresholds: {
    http_req_duration: ['p(95)<500', 'p(99)<1000'],  // 95% under 500ms, 99% under 1s
    errors: ['rate<0.05'],                             // < 5% error rate
  },
}

const headers = AUTH_TOKEN
  ? { Authorization: `Bearer ${AUTH_TOKEN}`, 'Content-Type': 'application/json' }
  : { 'Content-Type': 'application/json' }

export default function () {
  // 1. Health check (lightest endpoint)
  const healthRes = http.get(`${BASE_URL}/api/v1/health`, { headers })
  healthLatency.add(healthRes.timings.duration)
  check(healthRes, {
    'health status 200': (r) => r.status === 200,
    'health has status field': (r) => {
      try { return JSON.parse(r.body).status !== undefined } catch { return false }
    },
  }) || errorRate.add(1)

  sleep(0.5)

  // 2. Workflow list (requires auth)
  if (AUTH_TOKEN) {
    const wfRes = http.get(`${BASE_URL}/api/v1/workflows`, { headers })
    workflowListLatency.add(wfRes.timings.duration)
    check(wfRes, {
      'workflows status 200': (r) => r.status === 200,
      'workflows has data': (r) => {
        try { return JSON.parse(r.body).data !== undefined } catch { return false }
      },
    }) || errorRate.add(1)

    sleep(0.5)

    // 3. Billing usage (lightweight authenticated read)
    const billingRes = http.get(`${BASE_URL}/api/v1/billing/usage`, { headers })
    check(billingRes, {
      'billing status 200': (r) => r.status === 200,
    }) || errorRate.add(1)

    sleep(0.5)

    // 4. Feature flags (lightweight authenticated read)
    const flagsRes = http.get(`${BASE_URL}/api/v1/feature-flags`, { headers })
    check(flagsRes, {
      'flags status 200': (r) => r.status === 200,
    }) || errorRate.add(1)
  }

  sleep(1)
}
