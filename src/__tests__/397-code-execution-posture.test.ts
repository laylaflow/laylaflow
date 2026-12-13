import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

// docs/CODE_EXECUTION.md says the Python node is unavailable in production because the runtime image
// ships no Python. If that changes, the host-subprocess sandbox becomes reachable by customers, so
// the change must be deliberate: update the docs and this test together.

describe('code execution posture', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8')
  const runtimeStage = dockerfile.slice(dockerfile.indexOf('FROM node:22-slim AS runtime'))

  it('the runtime image installs no Python, so the python node stays unavailable', () => {
    expect(runtimeStage.length).toBeGreaterThan(0)
    expect(runtimeStage.toLowerCase()).not.toContain('python')
  })

  it('the javascript sandbox exposes no host bindings other than console', () => {
    const src = readFileSync('src/services/js-sandbox.ts', 'utf8')
    const setProps = [...src.matchAll(/vm\.setProp\(vm\.global, '([A-Za-z_]+)'/g)].map((m) => m[1]).sort()
    expect(setProps).toEqual(['console', 'input'])
    expect(src).not.toMatch(/from 'node:(fs|child_process|net|http|https|os)'/)
  })

  it('the sandbox documentation exists and names the known gaps', () => {
    const doc = readFileSync('docs/CODE_EXECUTION.md', 'utf8')
    expect(doc).toContain('Known gaps')
    expect(doc).toContain('node_vm')
  })
})
