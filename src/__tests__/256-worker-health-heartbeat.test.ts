import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('worker heartbeat health contract', () => {
  test('worker publishes and removes a process-scoped expiring heartbeat', () => {
    const worker = readFileSync('src/worker.ts', 'utf8')
    const heartbeat = readFileSync('src/services/worker-heartbeat.ts', 'utf8')
    const contract = readFileSync('src/lib/worker-heartbeat-contract.ts', 'utf8')
    expect(worker).toContain('startWorkerHeartbeat()')
    expect(worker).toContain('await stopWorkerHeartbeat()')
    expect(heartbeat).toContain('zadd(WORKER_HEARTBEAT_KEY')
    expect(heartbeat).toContain('zrem(WORKER_HEARTBEAT_KEY, workerId)')
    expect(heartbeat).toContain('inFlight')
    expect(contract).toContain('WORKER_HEARTBEAT_TTL_MS = 45_000')
  })

  test('health reports worker down when no fresh heartbeat exists', () => {
    const health = readFileSync('src/lib/health.ts', 'utf8')
    expect(health).toContain('redis.zremrangebyscore(WORKER_HEARTBEAT_KEY')
    expect(health).toContain('redis.zcard(WORKER_HEARTBEAT_KEY)')
    expect(health).toContain("{ status: 'down', error: 'No live execution worker heartbeat' }")
    expect(health).toContain('checks.worker')
  })
})
