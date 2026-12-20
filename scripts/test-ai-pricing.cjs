/* Runtime tests for the pure pricing/model-compatibility services. This remains
 * runnable with Node + the project's TypeScript dev dependency, without Bun. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const root = path.resolve(__dirname, '..')
function loadTypeScript(relativePath, mocks = {}) {
  const source = fs.readFileSync(path.join(root, relativePath), 'utf8')
  const compiled = ts.transpileModule(source, {
    fileName: relativePath,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const sandbox = { exports: {}, require: (id) => Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : require(id) }
  vm.runInNewContext(compiled, sandbox, { filename: relativePath })
  return sandbox.exports
}

// src/services/ai-models.ts is dependency-free; load it once and share it.
const aiModelsModule = loadTypeScript('src/services/ai-models.ts')
const { normalizeAiModelId } = aiModelsModule
// ai-pricing imports ./ai-model-catalog (model metadata gate); the catalog is
// dependency-free apart from ./ai-models, so load it for real inside the same
// sandbox require map instead of letting the sandbox fall back to node require.
const aiModelCatalog = loadTypeScript('src/services/ai-model-catalog.ts', { './ai-models': aiModelsModule })
const { AI_PRICING_CATALOG_VERSION, estimateAiCostMicrousd } = loadTypeScript('src/services/ai-pricing.ts', { './ai-model-catalog': aiModelCatalog })
// src/lib/sub-nodes.ts is dependency-free (type-only imports), so the real
// module is loaded and the real readToolBindings/constants are exercised.
const subNodes = loadTypeScript('src/lib/sub-nodes.ts')
const agentTraining = loadTypeScript('src/lib/agent-training.ts')
const agentSkillUtils = loadTypeScript('src/lib/agent-skill-utils.ts')
const agentProfile = loadTypeScript('src/lib/agent-profile.ts')
const aiBudget = loadTypeScript('src/services/ai-budget.ts', {
  '@/lib/agent-training': agentTraining,
  '@/lib/agent-skill-utils': agentSkillUtils,
  '@/lib/agent-profile': agentProfile,
  '@/lib/db': { supabaseAdmin: {} },
  '@/lib/logger': { default: { error() {}, warn() {}, info() {} } },
  './ai-pricing': { AI_PRICING_CATALOG_VERSION, estimateAiCostMicrousd },
  './ai-models': { normalizeAiModelId },
  '@/lib/sub-nodes': subNodes,
  // Only the monthly-cap refusal path (not exercised by this script) touches
  // these; stubs fail loudly if that ever changes instead of lying silently.
  '@/lib/plan-limits': {
    getAiMonthlyUsage: async () => { throw new Error('plan-limits is not exercised by test-ai-pricing') },
    aiMonthlyMessage: () => { throw new Error('plan-limits is not exercised by test-ai-pricing') },
  },
})
const cases = [
  ['OpenAI mini standard rates', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000 }), 750, 'priced'],
  ['RAG generation plus embeddings', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000, embeddingModel: 'text-embedding-3-small', embeddingTokens: 1000 }), 770, 'priced'],
  ['OpenAI GPT-6 Luna cached input', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 400 }), 564, 'priced'],
  ['Anthropic 5m and 1h cache writes', estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 200, cacheWrite5mInputTokens: 100, cacheWrite1hInputTokens: 50 }), 12470, 'priced'],
  ['Cache tokens with unknown provider-specific cache rate remain unpriced', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 1000, cacheReadInputTokens: 100 }), null, 'usage_incomplete'],
  ['Anthropic Sonnet 5.5', estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 1000 }), 12000, 'priced'],
  ['GPT-6 Luna short context', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 1000 }), 600, 'priced'],
  ['GPT-6 Luna long context', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 272001, outputTokens: 1000 }), 55151, 'priced'],
  ['GPT-6 Luna long-context cache rate', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-luna', inputTokens: 272001, outputTokens: 1000, cacheReadInputTokens: 1000 }), 54971, 'priced'],
  ['Haiku 5.5 long-context cache rate', estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 100001, outputTokens: 1000, cacheReadInputTokens: 100 }), 52506, 'priced'],
  ['Haiku 5.5 long context', estimateAiCostMicrousd({ provider: 'anthropic', model: 'claude-haiku-5-5', inputTokens: 100001, outputTokens: 1000 }), 52501, 'priced'],
  ['Unknown model is unpriced', estimateAiCostMicrousd({ provider: 'openai', model: 'custom-deployment', inputTokens: 1000, outputTokens: 1000 }), null, 'unpriced_model'],
  ['Missing provider usage is not priced', estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-4o-mini', inputTokens: null, outputTokens: 1000 }), null, 'usage_incomplete'],
]
for (const [name, result, expectedCost, expectedStatus] of cases) {
  assert.equal(result.costMicrousd, expectedCost, `${name}: cost`)
  assert.equal(result.costStatus, expectedStatus, `${name}: status`)
  assert.equal(result.pricingVersion, AI_PRICING_CATALOG_VERSION, `${name}: version`)
}
for (const [model, expectedShort, expectedLong] of [
  ['gpt-6-astra', 60000, 5515020],
  ['gpt-6.1-sol', 12000, 1103004],
  ['gpt-6.1-terra', 6000, 551502],
]) {
  assert.equal(estimateAiCostMicrousd({ provider: 'openai', model, inputTokens: 1000, outputTokens: 1000 }).costMicrousd, expectedShort, model + ' short-context cost')
  assert.equal(estimateAiCostMicrousd({ provider: 'openai', model, inputTokens: 272001, outputTokens: 1000 }).costMicrousd, expectedLong, model + ' long-context cost')
}
assert.deepEqual([
  estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite30mInputTokens: 1000 }).costMicrousd,
  estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite12hInputTokens: 1000 }).costMicrousd,
  estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 272001, outputTokens: 0, cacheWrite30mInputTokens: 272001 }).costMicrousd,
  estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 272001, outputTokens: 0, cacheWrite12hInputTokens: 272001 }).costMicrousd,
], [12500, 25000, 6800025, 13600050])
assert.equal(estimateAiCostMicrousd({ provider: 'openai', model: 'gpt-6-astra', inputTokens: 1000, outputTokens: 0, cacheWrite30mInputTokens: 1001 }).costStatus, 'usage_incomplete')
assert.equal(normalizeAiModelId('anthropic', 'claude-sonnet-4-20250514'), 'claude-sonnet-5-5')
assert.equal(normalizeAiModelId('anthropic', 'claude-3-haiku-20240307'), 'claude-haiku-5-5')
assert.equal(normalizeAiModelId('openai', 'gpt-4-turbo'), 'gpt-4o')
const openaiUsage = aiBudget.extractAiUsageDetails({ usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 250 } } })
assert.equal(openaiUsage.cacheReadInputTokens, 250)
assert.equal(openaiUsage.usageReported, undefined)
const anthropicUsage = aiBudget.extractAiUsageDetails({ usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 250, cache_creation_input_tokens: 12, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 2 } } })
assert.equal(anthropicUsage.cacheReadInputTokens, 250)
assert.equal(anthropicUsage.cacheWrite5mInputTokens, 10)
assert.equal(anthropicUsage.cacheWrite1hInputTokens, 2)
assert.equal(anthropicUsage.usageReported, undefined)
const normalizedAgentUsage = aiBudget.extractAiUsageDetails({ usage: { promptTokens: 1000, completionTokens: 100, cacheReadInputTokens: 25, cacheWrite5mInputTokens: 7, cacheWrite1hInputTokens: 3 } })
assert.equal(normalizedAgentUsage.cacheReadInputTokens, 25)
assert.equal(normalizedAgentUsage.cacheWrite5mInputTokens, 7)
assert.equal(normalizedAgentUsage.cacheWrite1hInputTokens, 3)
const ambiguousCacheUsage = aiBudget.extractAiUsageDetails({ usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 12 } })
assert.equal(ambiguousCacheUsage.usageReported, false)
console.log(`AI pricing/cache runtime checks passed: ${cases.length + 12}/${cases.length + 12}; catalog=${AI_PRICING_CATALOG_VERSION}`)
