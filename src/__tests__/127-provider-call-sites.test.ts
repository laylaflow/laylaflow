import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Inventory of every place LaylaFlow can send a request to a model provider (Phase 3, 3.1: "identify any bypasses").
// If this test fails because a NEW file or caller appeared, that is the point: review it for the model-policy gate
// and the budget reservation, then add it to the lists below (and to the table in docs/PHASE_3_ADVANCED_AI.md).

const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
  return /\.(ts|tsx)$/.test(name) ? [path] : []
})
const files = sourceFiles('src')
const text = new Map(files.map(file => [file, readFileSync(file, 'utf8')]))
const has = (file: string, pattern: RegExp) => pattern.test(text.get(file) ?? '')
const filesWith = (pattern: RegExp) => files.filter(file => pattern.test(text.get(file)!)).sort()

describe('where requests to a model provider can originate', () => {
  test('only these files name a model provider\'s API host', () => {
    expect(filesWith(/api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com/).filter(file => !file.startsWith('src/lib/'))).toEqual([
      'src/proxy.ts',                             // CSP connect-src allowlist only — the proxy never sends a provider request
      'src/services/ai-orchestrator.ts',          // chat/messages: completeText, runReActLoop, runRAGPipeline
      'src/services/connectors/openai-extra.ts',  // embeddings through the integration path
      'src/services/integration-manager.ts',      // managed AI operations (and key-check model listing, no tokens)
      'src/services/node-executors/ai.ts',           // OpenAI, AI agent and RAG workflow nodes
      'src/services/node-executors/integrations.ts', // custom connector node + custom connector AI classification
      'src/services/rag-service.ts',              // embeddings
    ])
  })

  // A caller outside these lists would be a new route to a provider that nobody has checked.
  const callers = (symbols: RegExp, exclude: RegExp[]) => filesWith(symbols).filter(file => !exclude.some(pattern => pattern.test(file)))
  const infrastructure = [/^src\/services\/index\.ts$/, /^src\/services\/agent-eval/]
  test('who calls the chat completion entry points', () => {
    expect(callers(/\bcompleteText\b/, [...infrastructure, /^src\/services\/ai-orchestrator\.ts$/])).toEqual([
      'src/app/api/v1/ai/workflows/explain/route.ts', 'src/app/api/v1/ai/workflows/generate/route.ts',
      'src/app/api/v1/docs/chat/route.ts', 'src/services/execution-diagnosis.ts',
    ])
    expect(callers(/\brunReActLoop\b/, [...infrastructure, /^src\/services\/ai-orchestrator\.ts$/])).toEqual(['src/services/agent-delegation.ts', 'src/services/agent-service.ts'])
    expect(callers(/\brunRAGPipeline\b/, [...infrastructure, /^src\/services\/ai-orchestrator\.ts$/])).toEqual(['src/app/api/v1/ai/rag/query/route.ts', 'src/services/node-executors/ai.ts'])
  })
  test('who calls the embedding entry points', () => {
    expect(callers(/\b(embedText|embedTextWithUsage)\b/, [...infrastructure, /^src\/services\/rag-service\.ts$/])).toEqual(['src/services/ai-orchestrator.ts'])
    // The batch entry point: knowledge base ingestion sends its chunks in batches, agent memory batches its notes.
    expect(callers(/\bembedTextsWithUsage\b/, [...infrastructure, /^src\/services\/rag-service\.ts$/])).toEqual(['src/services/agent-memory.ts', 'src/services/knowledge-base-ingestion.ts'])
    expect(callers(/\bingestKnowledgeBaseDocument\b/, [...infrastructure, /^src\/services\/knowledge-base-ingestion\.ts$/])).toEqual(['src/services/knowledge-ingest-with-budget.ts'])
  })
})

describe('every caller applies the model policy and the budget', () => {
  const GATE = /\bgateAiModel\b/
  const EMBED_GATE = /\bgateEmbeddingModel\b/
  const RESERVE = /\breserveAiRunBudget\b/
  const FINALIZE = /\bfinalizeAiRunBudget\b/
  const expectations: Array<[string, RegExp[]]> = [
    ['src/services/execution-diagnosis.ts', [GATE, RESERVE, FINALIZE]],
    ['src/app/api/v1/ai/workflows/explain/route.ts', [GATE, RESERVE, FINALIZE]],
    ['src/app/api/v1/ai/workflows/generate/route.ts', [GATE, RESERVE, FINALIZE]],
    ['src/app/api/v1/ai/rag/query/route.ts', [GATE, EMBED_GATE, RESERVE, FINALIZE]],
    ['src/services/knowledge-ingest-with-budget.ts', [EMBED_GATE, RESERVE, FINALIZE]],
    ['src/services/node-executors/ai.ts', [EMBED_GATE]],
    ['src/services/node-executors/integrations.ts', [GATE, EMBED_GATE, RESERVE, FINALIZE]],
    ['src/services/integration-manager.ts', [GATE, EMBED_GATE, RESERVE, FINALIZE]],
    ['src/services/execution-engine.ts', [GATE, RESERVE, FINALIZE]],
    // Agent runs: gated and reserved by the route, re-gated before every later model request, children reserve their own.
    ['src/app/api/v1/ai/agent/run/route.ts', [RESERVE, /\bassertModelStillAllowed\b/, /\bbeforeProviderCall\b/]],
    ['src/services/agent-service.ts', [/\bbeforeProviderCall\b/]],
    ['src/services/agent-delegation.ts', [/\bbeforeModelCall\b/, /\breserveBudget\b/, /\bsettleBudget\b/]],
    ['src/services/agent-run-extensions.ts', [RESERVE, FINALIZE]],
    ['src/services/agent-run-audit.ts', [FINALIZE]],
  ]
  for (const [file, patterns] of expectations) {
    test(`${file.replace('src/', '')}`, () => {
      for (const pattern of patterns) expect(has(file, pattern)).toBe(true)
    })
  }
  test('the integration path that serves embeddings is the one that gates them', () => {
    // openai-extra makes the embedding request itself; its model gate and budget live in integration-manager.
    expect(has('src/services/connectors/openai-extra.ts', /\bgateAiModel\b|\breserveAiRunBudget\b/)).toBe(false)
    expect(has('src/services/ai-model-gate.ts', /openai-extra/)).toBe(true)
  })
})

describe('what is deliberately outside the budget', () => {
  test('the quality-fixture capture script is a manual tool that needs --confirm and a key, and nothing in src uses it', () => {
    const script = readFileSync('scripts/capture-quality-fixture.ts', 'utf8')
    expect(script).toContain('--confirm')
    expect(filesWith(/from ['"][^'"]*capture-quality-fixture/)).toEqual([])
  })
  test('the docs chat route only reaches the provider for a signed-in person, inside their organization\'s budget and model policy', () => {
    // Anonymous visitors get the static help search. The AI branch needs a session, is gated by
    // the org model policy, reserves and settles budget (daily and monthly plan cap) and keeps a
    // 300 token ceiling and a 500 character question cap.
    const route = readFileSync('src/app/api/v1/docs/chat/route.ts', 'utf8')
    expect(route).toContain('tryGetSessionContext(req)')
    expect(route).toContain('if (!session || (!localAiConfigured && !apiKey)) return staticAnswer()')
    expect(route).toContain('checkRateLimit(`docs-chat:user:${session.userId}`')
    expect(route).toContain('maxTokens: 300')
    expect(route).toContain('gateAiModel(')
    expect(route).toContain('reserveAiRunBudget(')
    expect(route).toContain('finalizeAiRunBudget(')
    // The provider call comes after the gate and the reservation.
    expect(route.indexOf('gateAiModel(')).toBeLessThan(route.indexOf('reserveAiRunBudget('))
    expect(route.indexOf('reserveAiRunBudget(')).toBeLessThan(route.indexOf('completeText({'))
  })
})
