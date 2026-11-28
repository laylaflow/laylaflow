import { describe, expect, test } from 'bun:test'
import { listPricedChatModels } from '@/services/ai-pricing'
import {
  AI_MODEL_CATALOG_VERSION,
  AI_MODEL_TASK_PROFILES,
  checkAiModelTask,
  getAiEmbeddingMetadata,
  getAiModelMetadata,
  listAiEmbeddingModels,
} from '@/services/ai-model-catalog'
import { describeRouteRefusal, planModelRoute } from '@/services/ai-routing'
import { estimateWorkflowAiNodeTokenEstimate } from '@/services/ai-budget'

describe('verified model capability catalog', () => {
  test('distinguishes provider capabilities from capabilities supported by LaylaFlow adapters', () => {
    const astra = getAiModelMetadata('openai', 'gpt-6-astra')
    expect(astra).toMatchObject({ contextWindowTokens: 1_050_000, maxOutputTokens: 128_000, metadataVerified: true })
    expect(astra.providerCapabilities).toContain('tools')
    expect(astra.laylaFlowCapabilities).not.toContain('tools')
    expect(astra.adapterNote).toContain('Responses API')

    const mini = getAiModelMetadata('openai', 'gpt-4o-mini')
    expect(mini.laylaFlowCapabilities).toContain('tools')
    expect(mini.contextWindowTokens).toBe(128_000)
  })

  test('unknown model metadata is explicit and never guessed', () => {
    const unknown = getAiModelMetadata('openai', 'custom-private-model')
    expect(unknown).toMatchObject({ metadataVerified: false, contextWindowTokens: null, maxOutputTokens: null, availability: 'unknown' })
    expect(unknown.sourceUrl).toBeNull()
  })

  test('agent task requires tool calling supported by the active adapter', () => {
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-6-astra', task: 'agent', estimatedInputTokens: 1000, maxOutputTokens: 1000 })).toMatchObject({ ok: false, code: 'AI_MODEL_TOOLS_UNSUPPORTED' })
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-4o-mini', task: 'agent', estimatedInputTokens: 1000, maxOutputTokens: 1000 })).toEqual({ ok: true })
    expect(checkAiModelTask({ provider: 'anthropic', model: 'claude-sonnet-5-5', task: 'agent', estimatedInputTokens: 1000, maxOutputTokens: 1000 })).toEqual({ ok: true })
    expect(checkAiModelTask({ provider: 'openai', model: 'custom-private-model', task: 'agent', estimatedInputTokens: 1000, maxOutputTokens: 1000 })).toMatchObject({ ok: false, code: 'AI_MODEL_TOOLS_UNSUPPORTED' })
  })

  test('task input/output budgets and model context windows are both enforced', () => {
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-4o-mini', task: 'docs_chat', estimatedInputTokens: 16_001, maxOutputTokens: 100 })).toMatchObject({ ok: false, code: 'AI_TASK_INPUT_LIMIT' })
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-4o-mini', task: 'agent', estimatedInputTokens: 120_000, maxOutputTokens: 16_000 })).toMatchObject({ ok: false, code: 'AI_MODEL_CONTEXT_WINDOW_EXCEEDED' })
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-4o-mini', task: 'agent', estimatedInputTokens: 1000, maxOutputTokens: 16_001 })).toMatchObject({ ok: false, code: 'AI_TASK_OUTPUT_LIMIT' })
    expect(checkAiModelTask({ provider: 'openai', model: 'gpt-4o-mini', task: 'agent', estimatedInputTokens: Number.NaN, maxOutputTokens: 100 })).toMatchObject({ ok: false, code: 'AI_MODEL_TOKEN_ESTIMATE_INVALID' })
  })

  test('routing rejects a provider-capable but adapter-incompatible agent model before a provider call', () => {
    const plan = planModelRoute({
      primary: { provider: 'openai', model: 'gpt-6-astra' },
      estimatedInputTokens: 1000,
      maxOutputTokens: 1000,
      policy: null,
      task: 'agent',
      hasCredential: () => true,
    })
    expect(plan.candidates).toEqual([])
    expect(plan.rejected[0]).toMatchObject({ reason: 'task_incompatible', code: 'AI_MODEL_TOOLS_UNSUPPORTED' })
    expect(describeRouteRefusal(plan).code).toBe('AI_MODEL_TOOLS_UNSUPPORTED')
  })

  test('embedding metadata reflects the fixed 1,536-dimensional vector index', () => {
    expect(getAiEmbeddingMetadata('openai', 'text-embedding-3-small')).toMatchObject({ maxInputTokens: 8192, dimensions: 1536, knowledgeBaseCompatible: true })
    expect(getAiEmbeddingMetadata('openai', 'text-embedding-ada-002')).toMatchObject({ dimensions: 1536, knowledgeBaseCompatible: true })
    expect(getAiEmbeddingMetadata('openai', 'text-embedding-3-large')).toMatchObject({ dimensions: 3072, knowledgeBaseCompatible: false })
    expect(listAiEmbeddingModels()).toHaveLength(3)
  })

  test('workflow token estimation separates prompt input from total output reservation', () => {
    const estimate = estimateWorkflowAiNodeTokenEstimate('openai_completion', { prompt: 'p'.repeat(3_000), maxTokens: 4096 }, {})
    expect(estimate?.estimatedInputTokens).toBeGreaterThanOrEqual(1000)
    expect(estimate?.estimatedInputTokens).toBeLessThan(1020)
    expect(estimate).toMatchObject({ maxOutputTokens: 4096, maxOutputTokensPerCall: 4096, rounds: 1 })
    expect(estimateWorkflowAiNodeTokenEstimate('sub_workflow', {}, {})).toBeNull()
  })

  test('priced model catalogue carries metadata and task profiles are versioned', () => {
    expect(AI_MODEL_CATALOG_VERSION).toContain('2026-11-19')
    expect(AI_MODEL_TASK_PROFILES.agent).toMatchObject({ maxInputTokens: 120_000, maxOutputTokens: 16_000, requiredCapabilities: ['chat', 'tools'] })
    expect(listPricedChatModels().find(model => model.model === 'gpt-6-astra')).toMatchObject({ metadataVerified: true, contextWindowTokens: 1_050_000 })
  })
})
