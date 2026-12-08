import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { list } from '@/services/node-executor-registry'

// Mirrors EXECUTABLE_NODE_TYPES in src/app/api/v1/ai/workflows/generate/route.ts:
// the route accepts every registered executor type except the non-executable
// composition helpers, plus the orchestrated start/approval/sub-flow types.
const executableNodeTypes = new Set([
  ...list().map(executor => executor.type).filter(type => type !== 'merge' && type !== 'transform' && type !== 'mcp_tool'),
  'manual_trigger',
  'human_approval',
  'manual_handoff',
  'sub_workflow',
])

describe('AI workflow generation node type contract', () => {
  it('keeps the generation system prompt inside the executable node type set', () => {
    const routeSource = readFileSync(join(process.cwd(), 'src/app/api/v1/ai/workflows/generate/route.ts'), 'utf8')
    const promptMatch = routeSource.match(/Only use these executable node types: ([^.]+)\./)
    expect(promptMatch).not.toBeNull()
    const promptTypes = (promptMatch as RegExpMatchArray)[1].split(',').map(type => type.trim()).filter(Boolean)
    expect(promptTypes.length).toBeGreaterThan(5)
    for (const type of promptTypes) {
      expect(executableNodeTypes.has(type)).toBe(true)
    }
  })

  it('keeps the E2E instrumented generation fixture inside the executable node type set', () => {
    const smokeSource = readFileSync(join(process.cwd(), 'scripts/e2e-smoke.mjs'), 'utf8')
    const branchIndex = smokeSource.indexOf("userText.includes('Return only the JSON workflow definition')")
    expect(branchIndex).toBeGreaterThan(0)
    const fixtureLine = smokeSource
      .slice(branchIndex, smokeSource.indexOf('\n', branchIndex) + 400)
      .split('\n')
      .find(line => line.includes('content = JSON.stringify({ nodes:'))
    expect(fixtureLine).toBeDefined()
    // Node type literals inside the stub's canned workflow fixture.
    const fixtureTypes = [...(fixtureLine as string).matchAll(/type: '([^']+)'/g)].map(match => match[1])
    expect(fixtureTypes.length).toBeGreaterThan(0)
    for (const type of fixtureTypes) {
      expect(executableNodeTypes.has(type)).toBe(true)
    }
    // Regression guard for CI run 44482982271: the instrumented provider once
    // emitted the legacy non-executable 'trigger' type and the route rejected
    // every generated draft, failing the runtime integration job.
    expect(fixtureTypes).not.toContain('trigger')
    expect(executableNodeTypes.has('manual_trigger')).toBe(true)
  })
})
