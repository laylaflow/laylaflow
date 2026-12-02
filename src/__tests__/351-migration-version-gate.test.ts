import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Two sessions picking the same migration number has happened repeatedly (0198, 0201, 0204). The CI database job
// already runs scripts/check-migration-versions.mjs, but only after a push. Running it under `bun test` means every
// session finds out before pushing. The script reads supabase/migrations under the current directory, so the
// fixtures below run it in a scratch directory and the real folder is checked last.

const SCRIPT = join(process.cwd(), 'scripts', 'check-migration-versions.mjs')

function run(cwd: string) {
  const result = spawnSync('node', [SCRIPT], { cwd, encoding: 'utf8' })
  return { code: result.status, output: `${result.stdout}${result.stderr}` }
}

function fixture(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'))
  mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true })
  for (const file of files) writeFileSync(join(dir, 'supabase', 'migrations', file), '-- test\n')
  return dir
}

describe('migration version gate', () => {
  test('passes when every number is used once', () => {
    const dir = fixture(['0001_a.sql', '0002_b.sql', '0010_c.sql'])
    try { expect(run(dir).code).toBe(0) } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('fails and names both files when two migrations share a number', () => {
    const dir = fixture(['0204_office_run_data_sealing.sql', '0204_webhook_responses.sql', '0205_other.sql'])
    try {
      const result = run(dir)
      expect(result.code).toBe(1)
      expect(result.output).toContain('Duplicate migration version 0204')
      expect(result.output).toContain('0204_office_run_data_sealing.sql')
      expect(result.output).toContain('0204_webhook_responses.sql')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('fails on a file name that is not number_name.sql', () => {
    const dir = fixture(['0001_a.sql', 'webhook_responses.sql'])
    try {
      const result = run(dir)
      expect(result.code).toBe(1)
      expect(result.output).toContain('webhook_responses.sql')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('the real migrations folder has unique numbers right now', () => {
    const result = run(process.cwd())
    expect(result.output).toContain('version prefixes are unique')
    expect(result.code).toBe(0)
  })
})
