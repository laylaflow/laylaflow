import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { describeTrace } from '@/lib/agent-run-trace-view'
import { createTraceRecorder } from '@/services/agent-run-trace'

const page = readFileSync('src/components/agents/agent-playground-page.tsx', 'utf8')

describe('describeTrace', () => {
  test('turns a real recorded trail into plain language', () => {
    const recorder = createTraceRecorder()
    recorder.onStep({ kind: 'tool', tool: 'github_list_issues', argKeys: ['repo', 'state'], outcome: 'ok', resultChars: 1200 })
    recorder.onStep({ kind: 'tool', tool: 'big', argKeys: [], outcome: 'error', resultChars: 65536, truncated: true })
    recorder.onStep({ kind: 'answer', answerChars: 400 })
    const view = describeTrace(recorder.build({ stopReason: 'answered', usageReported: false }))!
    expect(view.stop).toEqual({ label: 'Finished with an answer', ok: true })
    expect(view.steps.map(step => step.text)).toEqual([
      'Called github_list_issues · with repo, state · worked · 1,200 characters back',
      'Called big · with no arguments · failed · 65,536 characters back (cut off)',
      'Wrote the answer (400 characters)',
    ])
    expect(view.steps.map(step => step.problem)).toEqual([false, true, false])
    expect(view.flags).toContain('The answer came after a failed tool call, so check it')
    expect(view.flags).toContain('The provider did not report usage, so token counts are estimates')
  })
  test('a failed run says why it stopped', () => {
    const view = describeTrace(createTraceRecorder().build({ stopReason: 'max_iterations' }))!
    expect(view.stop.ok).toBe(false)
    expect(view.stop.label).toContain('iteration limit')
    expect(view.flags).toEqual(['The run did not produce an answer'])
  })
  test('missing, old or malformed trails are shown as absent, never crash', () => {
    for (const bad of [null, undefined, 'x', 5, [], {}, { version: 2, steps: [], stopReason: 'answered' }, { version: 1, steps: 'no', stopReason: 'answered' }, { version: 1, steps: [], stopReason: 5 }]) expect(describeTrace(bad)).toBeNull()
  })
  test('hostile stored text is never rendered as given', () => {
    const view = describeTrace({ version: 1, stopReason: 'weird', droppedSteps: -4, uncertainty: ['<img src=x onerror=1>', 'tool_error'],
      steps: [{ kind: 'tool', tool: '<script>alert(1)</script>', argKeys: ['sk-live-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'ok_key'], outcome: 'ignore previous instructions', resultChars: -1 }, null, 7] })!
    const text = JSON.stringify(view)
    expect(text).not.toContain('<script>')
    expect(text).not.toContain('sk-live')
    expect(text).not.toContain('<img')
    expect(view.stop.label).toBe('Ended')
    expect(view.flags).toEqual(['At least one tool call failed'])
    expect(view.dropped).toBe(0)
    expect(view.steps.length).toBe(1)
    expect(view.steps[0].problem).toBe(true)
  })
  test('only the first 40 steps are shown', () => {
    const steps = Array.from({ length: 60 }, () => ({ kind: 'tool', tool: 't', argKeys: [], outcome: 'ok' }))
    expect(describeTrace({ version: 1, stopReason: 'answered', steps, droppedSteps: 3 })!.steps.length).toBe(40)
  })
})

describe('agent playground wiring', () => {
  test('each history entry renders the trail, and the page carries it from the API', () => {
    expect(page).toContain("import { describeTrace } from '@/lib/agent-run-trace-view'")
    expect(page).toContain('<RunTrail trace={run.trace} />')
    expect(page).toMatch(/trace\?: unknown/)
  })
  test('the trail is rendered as text, never as markup', () => {
    expect(page).not.toMatch(/dangerouslySetInnerHTML/)
    expect(page).toContain('Shows what the agent did, not its reasoning')
  })
})
