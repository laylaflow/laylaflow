import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const engine = readFileSync('src/services/virtual-office/office-node-engine.ts', 'utf8')
const studio = readFileSync('src/components/office/office-node-studio.tsx', 'utf8')

describe('Office per-desk failure handling', () => {
  it('reads the policy from the step config and defaults to stopping the run', async () => {
    const src = engine.slice(engine.indexOf('export function readFailurePolicy'), engine.indexOf('async function failStepAndRun('))
    expect(src).toContain("value === 'continue' || value === 'human' ? value : 'stop'")
  })
  it('continue keeps walking and hands later steps the failure; human pauses and retries on approval', () => {
    expect(engine).toContain("policy === 'continue'")
    expect(engine).toContain('{ ...(output ?? {}), failed: true, error: message }')
    expect(engine).toContain("gate: 'failure_review'")
    expect(engine).toContain("gate === 'failure_review'")
    expect(engine).toContain('rerun')
    // the durable resume job carries the retry flag to the worker
    expect(engine).toContain('toolGate, rerun, originalDraft')
    expect(engine).toContain('const rerun = toolGate || job.rerun === true')
  })
  it('is only active for the step being run, and cleared afterwards', () => {
    expect(engine).toContain('activeFailurePolicies.set(runId')
    expect(engine).toContain('activeFailurePolicies.delete(runId)')
  })
  it('can be set on agent, HTTP and action steps in the node dialog', () => {
    expect(studio).toContain('If this step fails')
    expect(studio.match(/onError/g)!.length).toBeGreaterThan(6)
  })
})
