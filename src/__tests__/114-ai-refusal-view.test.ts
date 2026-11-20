import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { describeRefusal, refusalCodeOf, refusalLabel } from '@/lib/ai-refusal-view'

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const codesIn = (text: string) => [...new Set(text.match(/\b(?:AI_MODEL_[A-Z_]+|AI_DAILY_BUDGET_EXCEEDED|AGENT_POLICY_[A-Z_]+|AGENT_MEMORY_DISABLED|AGENT_DELEGATION_DISABLED|EXECUTION_LIMIT_REACHED|RUN_INTERRUPTED|RUN_STATE_UNAVAILABLE)\b/g) ?? [])]

describe('plain-language refusals', () => {
  test('every refusal code the agent route and router can emit has a plain explanation', () => {
    const emitted = [...codesIn(read('src/app/api/v1/ai/agent/run/route.ts')), ...codesIn(read('src/services/ai-routing.ts')), ...codesIn(read('src/services/ai-model-gate.ts'))]
    expect(emitted.length).toBeGreaterThanOrEqual(10)
    const missing = emitted.filter(code => !describeRefusal(code))
    expect(missing).toEqual([])
  })
  test('each view says what happened, why and what to do, with no raw code or jargon', () => {
    for (const code of codesIn(read('src/services/ai-routing.ts') + read('src/app/api/v1/ai/agent/run/route.ts'))) {
      const view = describeRefusal(code)!
      for (const text of [view.title, view.why, view.next]) {
        expect(text.length).toBeGreaterThan(10)
        expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]+/)
      }
    }
  })
  test('fix links point at real pages that exist in the sidebar and are only for admins', () => {
    const types = read('src/lib/types.ts')
    for (const code of codesIn(read('src/services/ai-routing.ts') + read('src/app/api/v1/ai/agent/run/route.ts'))) {
      const view = describeRefusal(code)!
      if (view.fixPage) {
        expect(types).toContain(`'${view.fixPage}'`)
        expect(view.adminOnly).toBe(true)
        expect(view.fixLabel).toBeTruthy()
      }
    }
  })
  test('unknown, missing and prototype-style codes are not explained (the server message is kept)', () => {
    for (const code of ['SOMETHING_ELSE', '', null, undefined, 42, 'constructor', '__proto__', 'toString']) expect(describeRefusal(code)).toBeNull()
  })
  test('code is read defensively from an API error', () => {
    expect(refusalCodeOf({ body: { success: false, error: 'x', code: 'AI_MODEL_NOT_ALLOWED' } })).toBe('AI_MODEL_NOT_ALLOWED')
    for (const bad of [null, undefined, {}, { body: null }, { body: { code: 5 } }, 'x']) expect(refusalCodeOf(bad)).toBeNull()
  })
  test('history label is plain for known codes and the raw code otherwise', () => {
    expect(refusalLabel('AI_DAILY_BUDGET_EXCEEDED')).toBe('Daily AI budget reached')
    expect(refusalLabel('SOME_PROVIDER_ERROR')).toBe('SOME_PROVIDER_ERROR')
    expect(refusalLabel(null)).toBeNull()
  })
  test('the playground shows a persistent banner, clears it on the next run, and offers the fix only to admins', () => {
    const page = read('src/components/agents/agent-playground-page.tsx')
    expect(page).toContain('data-testid="refusal-banner"')
    expect(page).toContain('role="alert"')
    expect(page).toContain('setRefusal(null)')
    expect(page).toMatch(/canFix = Boolean\(view\.fixPage\) && \(user\?\.role === 'owner' \|\| user\?\.role === 'admin'\)/)
    expect(page).toContain('refusalLabel(run.error_code)')
    expect(page).toContain('refusalCodeOf(error)')
    // A refusal in the middle of a run must not claim that nothing ran.
    expect(page).toContain("refusal.message.includes('stopped before its next model call')")
    expect(page).toContain('Stopped part-way: earlier steps may have run')
    expect(fs.readFileSync(path.join(process.cwd(), 'src/app/api/v1/ai/agent/run/route.ts'), 'utf8')).toContain('The run was stopped before its next model call.')
  })
})
