import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

describe('final production hardening contracts', () => {
  test('trigger validation has a single global budget', () => {
    const src = read('src/services/execution-validator.ts')
    expect(src).toContain('const serialized = JSON.stringify(ctx)')
    expect(src).toContain("Buffer.byteLength(serialized, 'utf8')")
    expect(src).toContain('Context exceeds the ${MAX_SIZE_BYTES} byte limit')
  })

  test('invalid condition expressions fail closed instead of selecting false', () => {
    const src = read('src/services/node-executor-registry.ts')
    expect(src).toContain("code: 'INVALID_CONDITION'")
    expect(src).not.toContain('catch {\n        result = false')
  })

  test('generic HTTP execution filters sensitive response headers', () => {
    const src = read('src/services/node-executor-registry.ts')
    expect(src).toContain("'set-cookie'")
    expect(src).toContain("'www-authenticate'")
  })

  test('release workflow requires real deployed E2E credentials', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).toContain('Mandatory deployed E2E gate')
    expect(ci).toContain('test -n "$E2E_BASE_URL"')
  })

  test('release package has a valid semantic version', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string }
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
