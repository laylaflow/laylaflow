import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'

const run = (script: string, args: string[], env: Record<string, string> = {}) => Bun.spawnSync(['bun', script, ...args], { env: { PATH: process.env.PATH ?? '', ...env }, stdout: 'pipe', stderr: 'pipe' })
const script = readFileSync('scripts/load-test-queue.ts', 'utf8')

describe('queue load test safety', () => {
  test('refuses any database that is not on localhost, before connecting', () => {
    for (const url of ['postgres://u:p@db.bagnustifvkbaodoxesn.supabase.co:5432/postgres', 'postgres://u@10.0.0.5/postgres', 'not a url']) {
      const result = run('scripts/load-test-queue.ts', ['--db', url])
      expect(result.exitCode).toBe(2)
      expect(result.stderr.toString()).toContain('must be localhost')
    }
  })
  test('the environment variable cannot bypass the localhost check', () => {
    const result = run('scripts/load-test-queue.ts', [], { LOAD_TEST_DATABASE_URL: 'postgres://u@example.com/postgres' })
    expect(result.exitCode).toBe(2)
  })
  test('rejects out-of-range sizes', () => {
    expect(run('scripts/load-test-queue.ts', ['--workers', '100000']).exitCode).toBe(2)
    expect(run('scripts/load-test-queue.ts', ['--orgs', '0']).exitCode).toBe(2)
  })
  test('never reads the application database settings', () => {
    expect(script).not.toContain('SUPABASE_SERVICE_ROLE_KEY')
    expect(script).not.toContain('NEXT_PUBLIC_SUPABASE_URL')
    expect(script).not.toContain("from '@/lib/db'")
  })
  test('every row is created under a random prefix and removed in cleanup', () => {
    expect(script).toContain('const prefix = `lt${randomUUID()')
    expect(script).toContain('await cleanup()')
    expect(script).toContain("delete from executions where id like ${prefix + '-%'}")
  })
  test('has a negative control and checks both invariants', () => {
    expect(script).toContain('--control-no-ceiling')
    expect(script).toContain('duplicateClaims')
    expect(script).toContain('maxRunningPerOrgObserved')
  })
})

describe('load test database setup', () => {
  test('refuses a non-local server and a bad database name', () => {
    expect(Bun.spawnSync(['node', 'scripts/load-test-db-setup.mjs', 'postgres://u@db.example.com/postgres'], { stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(2)
    expect(Bun.spawnSync(['node', 'scripts/load-test-db-setup.mjs', 'postgres://u@127.0.0.1/postgres', 'bad;name'], { stdout: 'pipe', stderr: 'pipe' }).exitCode).toBe(2)
  })
  test('committed result reports are valid and show clean invariants', () => {
    const files = readdirSync('docs/load-test-results').filter(f => f.endsWith('.json'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const report = JSON.parse(readFileSync(`docs/load-test-results/${file}`, 'utf8'))
      expect(report.phases.length).toBe(4)
      for (const phase of report.phases) expect(phase.ok).toBe(true)
      const race = report.phases.find((p: { name: string }) => p.name === 'claim-race')
      expect(race.details.duplicateClaims).toBe(0)
      expect(race.details.maxRunningPerOrgObserved).toBeLessThanOrEqual(report.settings.ceiling)
    }
  })
})
