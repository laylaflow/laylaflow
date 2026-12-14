import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'

// The browser checks themselves run with `npm run test:browser:agent-ui` (a real browser, so not part of `bun test`).
// These tests only keep that suite wired in and honest: it exists, it is runnable, every spec fails loudly, and the
// test ids the specs rely on still exist in the pages.

const specDir = 'scripts/browser-agent-ui'
const specs = readdirSync(specDir).filter(name => name.endsWith('.cjs') && name !== 'lib.cjs')
const read = (file: string) => readFileSync(file, 'utf8')

describe('agent UI browser suite', () => {
  test('there is a runner, a package script, and the five specs', () => {
    expect(existsSync('scripts/test-browser-agent-ui.mjs')).toBe(true)
    expect(JSON.parse(read('package.json')).scripts['test:browser:agent-ui']).toBe('node scripts/test-browser-agent-ui.mjs')
    expect(specs.sort()).toEqual(['approvals.cjs', 'canvas-connectors.cjs', 'canvas-expression-picker.cjs', 'canvas-subnodes.cjs', 'data-store-grid.cjs', 'event-trigger.cjs', 'integration-action.cjs', 'mcp-runs.cjs', 'memory.cjs', 'model-policy.cjs', 'refusal.cjs', 'templates-subnodes.cjs', 'tool-policy.cjs', 'trail.cjs'])
  })
  test('every spec reports through the shared helper, so a crash or timeout is a failure and never a silent pass', () => {
    const lib = read(`${specDir}/lib.cjs`)
    expect(lib).toContain('process.exit(failed ? 1 : 0)')
    expect(lib).toMatch(/\.catch\(error => \{ console\.log\(`FAIL/)
    for (const spec of specs) {
      const text = read(`${specDir}/${spec}`)
      expect(text).toContain("require('./lib.cjs')")
      expect(text).toMatch(/\bmain\('/)
      expect(text).not.toMatch(/process\.exitCode\s*=/)
    }
  })
  test('the runner fails when any suite fails and never calls a real service', () => {
    const runner = read('scripts/test-browser-agent-ui.mjs')
    expect(runner).toContain('process.exit(failed ? 1 : 0)')
    expect(runner).toContain("'dummy-service-role-key'")
    expect(runner).not.toMatch(/sk-[A-Za-z0-9]{20}/)
  })
  test('the pages still carry the test ids and hooks the specs use', () => {
    const memory = read('src/components/settings/agent-memory-page.tsx')
    expect(memory).toContain('data-testid="memory-export"')
    expect(memory).toContain('data-testid="child-trail"')
    expect(memory).toContain('data-testid="memory-delete-all-private"')
    expect(read('src/components/settings/agent-tool-policy-page.tsx')).toContain('data-testid="resource-limits"')
    const playground = read('src/components/agents/agent-playground-page.tsx')
    expect(playground).toContain('data-testid="refusal-banner"')
    expect(playground).toContain('data-testid="run-trail"')
    for (const id of ['own-proposal-hint', 'own-execute-hint', 'self-approved-note']) expect(playground).toContain(`data-testid="${id}"`)
  })
})
