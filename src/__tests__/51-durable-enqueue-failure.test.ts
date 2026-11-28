import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('durable execution enqueue failure', () => {
  test('a persisted execution remains pending for recovery when queue publication fails', () => {
    const engine = fs.readFileSync(path.join(root, 'src/services/execution-engine.ts'), 'utf8')
    const catchAt = engine.indexOf("'Execution persisted but queue publication failed; durable recovery will retry'")
    expect(catchAt).toBeGreaterThan(-1)
    const catchStart = engine.lastIndexOf('} catch (error) {', catchAt)
    const catchEnd = engine.indexOf('\n    }', catchAt)
    expect(catchStart).toBeGreaterThan(-1)
    expect(catchEnd).toBeGreaterThan(catchStart)
    const catchBody = engine.slice(catchStart, catchEnd)
    expect(catchBody).toContain('return id')
    expect(catchBody).not.toContain("status: 'failed'")
    expect(catchBody).not.toContain('throw error')
  })
})
