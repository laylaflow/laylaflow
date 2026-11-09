import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('Phase 1 release gate wiring', () => {
  test('CI applies the invoice classification and effective-dated pricing SQL regressions', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
    expect(workflow).toContain('supabase/tests/0063_ai_invoice_match_classification.sql')
    expect(workflow).toContain('supabase/tests/0064_ai_organization_pricing_profiles.sql')
    expect(workflow).toContain('supabase/tests/0046_stale_execution_recovery.sql')
    expect(workflow).toContain('scripts/test-execution-lease-concurrency.sh')
  })

  test('the disposable database runner applies the same Phase 1 SQL regressions', () => {
    const runner = fs.readFileSync(path.join(root, 'scripts/test-disposable-db.mjs'), 'utf8')
    for (const file of [
      'supabase/tests/0063_ai_invoice_match_classification.sql',
      'supabase/tests/0064_ai_organization_pricing_profiles.sql',
      'supabase/tests/0046_stale_execution_recovery.sql',
    ]) {
      expect(runner).toContain(file)
    }
  })

  test('local runtime runner provides API and isolated-browser modes without hosted credentials', () => {
    const runner = fs.readFileSync(path.join(root, 'scripts/test-runtime-local.mjs'), 'utf8')
    expect(runner).toContain("process.argv.includes('--browser')")
    expect(runner).toContain('E2E_LOCAL_BOOTSTRAP: \'1\'')
    expect(runner).toContain('flowpilot-ai-local')
    expect(runner).toContain('supabase')
  })

  test('runtime CI starts disposable Supabase and Redis before two-user and two-browser E2E', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
    const runtimeJob = workflow.slice(workflow.indexOf('  runtime-integration:'), workflow.indexOf('  release-readiness:'))
    expect(runtimeJob).toContain('image: redis:7-alpine')
    expect(runtimeJob).toContain('supabase db reset --local')
    expect(runtimeJob).toContain('Run authenticated two-user workflow and collaboration E2E')
    expect(runtimeJob).toContain('Run authenticated browser collaboration and canvas E2E')
  })
})
