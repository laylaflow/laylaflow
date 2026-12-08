import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { checkAiModelTask } from '@/services/ai-model-catalog'
import { listPricedChatModels } from '@/services/ai-pricing'
import {
  DEFAULT_DESK_MODEL, DESK_MODEL_OPTIONS, deskModelProvider, unsupportedDeskModelMessage, UNSUPPORTED_DESK_MODEL_CODE,
} from '@/services/virtual-office/desk-model-options'
import { resolveDeskModel } from '@/services/virtual-office/desk-agent-model'

const runner = readFileSync('src/services/virtual-office/desk-agent-runner.ts', 'utf8')
const assignment = readFileSync('src/services/virtual-office/desk-assignment.ts', 'utf8')
const dialog = readFileSync('src/components/office/floor/assign-agent-dialog.tsx', 'utf8')
const page = readFileSync('src/components/office/office-page.tsx', 'utf8')
const inspector = readFileSync('src/components/office/floor/desk-inspector.tsx', 'utf8')

describe('Office agents use the model the owner chose', () => {
  it('offers only priced models, each on a provider a desk can run', () => {
    const priced = new Set(listPricedChatModels().map(item => `${item.provider}:${item.model}`))
    for (const option of DESK_MODEL_OPTIONS) {
      expect(priced.has(`${option.provider}:${option.model}`)).toBe(true)
      expect(deskModelProvider(option.model)).toBe(option.provider)
    }
    expect(deskModelProvider(DEFAULT_DESK_MODEL)).not.toBeNull()
  })

  it('refuses names it cannot run instead of falling back to OpenAI', () => {
    for (const name of ['glm-4.6', 'glm-4-flash', '', '   ', null, undefined]) expect(resolveDeskModel(name)).toBeNull()
    expect(unsupportedDeskModelMessage('glm-4-flash')).toContain('choose a model')
  })

  it('stops an unsupported model before any budget is reserved', () => {
    const guard = runner.indexOf('UNSUPPORTED_DESK_MODEL_CODE')
    const reserve = runner.indexOf('reserveAiRunBudget(')
    expect(UNSUPPORTED_DESK_MODEL_CODE).toBe('UNSUPPORTED_MODEL')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(reserve)
  })

  it('rejects unsupported models when hiring or changing an employee', () => {
    expect(assignment.match(/deskModelProvider\(/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('has no glm presets left and offers a picker in every hire form and the inspector', () => {
    expect(dialog).not.toMatch(/glm-/)
    expect(page).not.toMatch(/glm-/)
    expect(dialog).toContain('DeskModelSelect')
    expect(page).toContain('DeskModelSelect')
    expect(inspector).toContain('agent-model-editor')
  })

  it('lets every offered model pass the desk check for a plain call, and keeps tool runs to models that can use tools', () => {
    for (const option of DESK_MODEL_OPTIONS) {
      const gate = checkAiModelTask({ provider: option.provider, model: option.model, task: 'workflow', estimatedInputTokens: 4000, maxOutputTokens: 4096 })
      expect(gate).toEqual({ ok: true })
    }
    // A plain desk needs chat only. Only a desk that was given apps asks for tool calling, and only OpenAI and Claude do that.
    expect(runner).toContain("task: tools.kind === 'ready' ? 'agent' : 'workflow'")
    for (const option of DESK_MODEL_OPTIONS.filter(candidate => candidate.provider === 'openai' || candidate.provider === 'anthropic')) {
      expect(checkAiModelTask({ provider: option.provider, model: option.model, task: 'agent', estimatedInputTokens: 4000, maxOutputTokens: 4096 })).toEqual({ ok: true })
    }
  })
})
