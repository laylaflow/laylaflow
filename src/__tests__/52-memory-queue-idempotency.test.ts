import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('in-memory queue job identity', () => {
  test('enqueue deduplicates existing job IDs and reserves requeue for explicit recovery', () => {
    const queue = fs.readFileSync(path.join(root, 'src/services/queue-manager.ts'), 'utf8')
    const memoryStart = queue.indexOf('function createMemoryManager()')
    const redisStart = queue.indexOf('function createRedisManager()')
    const memory = queue.slice(memoryStart, redisStart)
    const enqueueStart = memory.indexOf('async enqueue(')
    const enqueueEnd = memory.indexOf('async requeue(', enqueueStart)
    const enqueue = memory.slice(enqueueStart, enqueueEnd)
    expect(enqueue).toContain('const existing = jobRegistry.get(registryKey)')
    expect(enqueue).toContain('if (existing) return existing.id')
    expect(enqueue).toContain('jobRegistry.set(registryKey, job)')
    expect(memory.slice(enqueueEnd)).toContain('async requeue(')
  })
})
