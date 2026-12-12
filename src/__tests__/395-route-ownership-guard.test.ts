import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

// Tenant-ownership guard (scripts/check-route-ownership.mjs). The script runs
// in `bun run ci`; this test runs it under `bun test` too, so a route that
// queries the database with no org scoping fails the normal test run.

describe('route ownership guard', () => {
  it('passes on the current routes', () => {
    const run = Bun.spawnSync(['node', 'scripts/check-route-ownership.mjs'], { cwd: process.cwd() })
    expect(run.stderr.toString()).toBe('')
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString()).toContain('check:ownership')
  })

  it('keeps every exemption justified with a reason', () => {
    const src = readFileSync('scripts/check-route-ownership.mjs', 'utf8')
    const block = src.slice(src.indexOf('NOT_ORG_SCOPED = new Map(['), src.indexOf(']))', src.indexOf('NOT_ORG_SCOPED = new Map([')))
    const entries = block.split('\n').filter((l) => l.trim().startsWith("['api/"))
    expect(entries.length).toBeGreaterThan(0)
    for (const line of entries) expect(line).toMatch(/',\s*'[^']{15,}'\]/)
  })

  it('is part of the ci script and has its own npm script', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.scripts.ci).toContain('check-route-ownership.mjs')
    expect(pkg.scripts['check:ownership']).toBe('node scripts/check-route-ownership.mjs')
  })

  it('SDK package review is limited to platform operators (a customer admin must not approve packages for every org)', () => {
    const src = readFileSync('src/app/api/v1/sdk-node-packages/[id]/review/route.ts', 'utf8')
    expect(src).toContain('if (!isPlatformOperator(ctx.email)) return notFound()')
  })
})
