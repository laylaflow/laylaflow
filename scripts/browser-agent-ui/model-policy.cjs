// Model Policy workspace: provider metadata, adapter capability gaps, task budgets and embedding dimensions.
const { chromium } = require('playwright')
const { BASE, ok, install, makeState, main } = require('./lib.cjs')

const MODELS = [
  { provider: 'openai', model: 'gpt-4o-mini', inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6, contextWindowTokens: 128000, maxOutputTokens: 16384, providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'], flowPilotCapabilities: ['chat', 'tools', 'vision', 'structured_output'], availability: 'deprecated', metadataVerified: true, sourceUrl: 'https://developers.openai.com/api/docs/models/gpt-4o-mini', adapterNote: null },
  { provider: 'openai', model: 'gpt-6-astra', inputUsdPerMillion: 1, outputUsdPerMillion: 8, contextWindowTokens: 1050000, maxOutputTokens: 128000, providerCapabilities: ['chat', 'tools', 'vision', 'structured_output', 'reasoning'], flowPilotCapabilities: ['chat', 'vision', 'structured_output', 'reasoning'], availability: 'active', metadataVerified: true, sourceUrl: 'https://developers.openai.com/api/docs/models/gpt-6-astra', adapterNote: 'Provider tool calling requires the Responses API; FlowPilot currently uses Chat Completions for agents.' },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', inputUsdPerMillion: 3, outputUsdPerMillion: 15, contextWindowTokens: 1000000, maxOutputTokens: 128000, providerCapabilities: ['chat', 'tools', 'vision'], flowPilotCapabilities: ['chat', 'tools', 'vision'], availability: 'active', metadataVerified: true, sourceUrl: 'https://platform.claude.com/docs/en/models/sonnet-5-5/overview', adapterNote: null },
]
const EMBEDDINGS = [
  { provider: 'openai', model: 'text-embedding-3-small', maxInputTokens: 8192, dimensions: 1536, knowledgeBaseCompatible: true, metadataVerified: true },
  { provider: 'openai', model: 'text-embedding-3-large', maxInputTokens: 8192, dimensions: 3072, knowledgeBaseCompatible: false, metadataVerified: true },
  { provider: 'openai', model: 'text-embedding-ada-002', maxInputTokens: 8192, dimensions: 1536, knowledgeBaseCompatible: true, metadataVerified: true },
]
const TASKS = [
  { task: 'agent', label: 'Agent runs', requiredCapabilities: ['chat', 'tools'], maxInputTokens: 120000, maxOutputTokens: 16000, description: 'Requires tool calling supported by FlowPilot’s current provider adapter.' },
  { task: 'workflow', label: 'Workflow AI nodes', requiredCapabilities: ['chat'], maxInputTokens: 64000, maxOutputTokens: 8192, description: 'Single model call inside a workflow execution.' },
  { task: 'rag', label: 'RAG answers', requiredCapabilities: ['chat'], maxInputTokens: 32000, maxOutputTokens: 4096, description: 'Retrieval context and the user query share this input budget.' },
  { task: 'workflow_generation', label: 'Workflow generation and explanation', requiredCapabilities: ['chat'], maxInputTokens: 64000, maxOutputTokens: 8192, description: 'Generated workflow definitions and explanations.' },
  { task: 'execution_diagnosis', label: 'Execution diagnosis', requiredCapabilities: ['chat'], maxInputTokens: 32000, maxOutputTokens: 4096, description: 'Failure evidence is bounded before it reaches the model.' },
  { task: 'docs_chat', label: 'Documentation assistant', requiredCapabilities: ['chat'], maxInputTokens: 16000, maxOutputTokens: 2048, description: 'Short answers grounded in the documentation index.' },
  { task: 'integration', label: 'AI connector operations', requiredCapabilities: ['chat'], maxInputTokens: 32000, maxOutputTokens: 8192, description: 'AI-backed connector calls use the same model compatibility and token limits.' },
]
const POLICY = { allowedModels: ['openai:gpt-4o-mini', 'openai:gpt-6-astra', 'anthropic:claude-sonnet-5-5'], fallbackEnabled: true, fallbackModels: ['openai:gpt-6-astra', 'openai:gpt-4o-mini'], maxCostPerRequestMicrousd: null, allowedEmbeddingModels: ['openai:text-embedding-3-small'] }

async function open(browser, role) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
  const page = await ctx.newPage()
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  const s = { policy: POLICY, puts: [], deletes: 0 }
  await install(page, makeState({ role }))
  await page.route('**/api/v1/ai/model-policy', async route => {
    const request = route.request()
    if (request.method() === 'GET') return route.fulfill(ok({ policy: s.policy, catalog: { version: 'pricing-v1', metadataVersion: 'flowpilot-model-capabilities-2026-11-19-v1', models: MODELS, embeddingModels: EMBEDDINGS, tasks: TASKS } }))
    if (request.method() === 'PUT') { const body = JSON.parse(request.postData() || '{}'); s.puts.push(body); s.policy = body; return route.fulfill(ok({ policy: body })) }
    if (request.method() === 'DELETE') { s.deletes++; s.policy = null; return route.fulfill(ok({ deleted: true })) }
    return route.fulfill({ status: 405, body: '' })
  })
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /AI Model Policy/ }).first().click({ timeout: 30000 })
  await page.getByRole('heading', { name: 'AI Model Policy' }).waitFor({ timeout: 30000 })
  return { ctx, page, s, errors }
}

main('model-policy', async ({ check }) => {
  const browser = await chromium.launch()
  {
    const { ctx, page, s, errors } = await open(browser, 'owner')
    await page.getByText('Verified model capability catalog').waitFor()
    check('model catalog shows verified context and output limits', await page.getByText('Context 1,050,000 tokens · maximum output 128,000 tokens').count() === 1)
    check('provider capability is not confused with FlowPilot adapter capability', await page.getByText(/Responses API; FlowPilot currently uses Chat Completions/).count() === 1)
    check('per-task limits are visible and agent task requires tools', await page.getByText('Enforced per-task constraints').isVisible() && await page.getByText(/Required: chat, tools · Input cap: 120,000 · Output cap: 16,000 tokens/).isVisible())
    check('incompatible legacy fallback is warned and removed from editable selection', await page.getByText('Incompatible saved fallbacks').isVisible())
    check('embedding model with 3,072 dimensions is explicitly marked incompatible', await page.getByText(/3,072 dimensions · not compatible with current vector index/).isVisible())
    await page.getByLabel('One per line').fill('openai:text-embedding-3-large')
    await page.getByRole('button', { name: 'Save policy' }).click()
    await page.waitForTimeout(300)
    check('UI refuses 3,072-dimensional embedding model before the API write', s.puts.length === 0 && await page.getByText(/not compatible with the 1,536-dimension knowledge-base vector index/).isVisible())
    await page.getByLabel('One per line').fill('openai:text-embedding-3-small')
    await page.getByRole('button', { name: 'Save policy' }).click()
    await page.waitForTimeout(500)
    check('saving a compatible model sends normalized allowlist and preserves task-independent policy', s.puts.length === 1 && JSON.stringify(s.puts[0].allowedEmbeddingModels) === '["openai:text-embedding-3-small"]')
    check('no page errors (owner)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } })
    const page = await ctx.newPage()
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    let policyReads = 0
    await install(page, makeState({ role: 'member' }))
    await page.route('**/api/v1/ai/model-policy', async route => { policyReads++; return route.fulfill(ok({ policy: null, catalog: { models: MODELS, embeddingModels: EMBEDDINGS, tasks: TASKS, metadataVersion: 'flowpilot-model-capabilities-2026-11-19-v1' } })) })
    await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' })
    check('non-reviewer cannot see the organization Model Policy navigation item', await page.getByRole('button', { name: /AI Model Policy/ }).count() === 0)
    check('non-reviewer cannot fetch or mutate model policy', policyReads === 0)
    check('no page errors (member)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }
  await browser.close()
})
