import { normalizeAiModelId } from './ai-models'

export type AiModelCapability = 'chat' | 'tools' | 'vision' | 'structured_output' | 'reasoning'
export type AiModelAvailability = 'active' | 'deprecated' | 'preview' | 'unknown'

export interface AiModelMetadata {
  provider: string
  model: string
  contextWindowTokens: number | null
  maxOutputTokens: number | null
  providerCapabilities: AiModelCapability[]
  /** Capabilities supported by LaylaFlow's current provider adapter, not merely by the upstream API. */
  laylaFlowCapabilities: AiModelCapability[]
  availability: AiModelAvailability
  metadataVerified: boolean
  sourceUrl: string | null
  verifiedAt: string | null
  adapterNote: string | null
}

export interface AiEmbeddingMetadata {
  provider: string
  model: string
  maxInputTokens: number
  dimensions: number
  knowledgeBaseCompatible: boolean
  metadataVerified: boolean
  sourceUrl: string
  verifiedAt: string
}

export type AiModelTask = 'agent' | 'workflow' | 'rag' | 'workflow_generation' | 'execution_diagnosis' | 'docs_chat' | 'integration'
export type AiEmbeddingTask = 'knowledge_base' | 'generic'

export interface AiModelTaskProfile {
  task: AiModelTask
  label: string
  requiredCapabilities: AiModelCapability[]
  maxInputTokens: number
  maxOutputTokens: number
  description: string
}

export const AI_MODEL_CATALOG_VERSION = 'laylaflow-model-capabilities-2026-11-19-v1'
export const AI_MODEL_CATALOG_REVIEWED_AT = '2026-11-19'
export const KNOWLEDGE_BASE_EMBEDDING_DIMENSIONS = 1536

const OPENAI = 'https://developers.openai.com/api/docs/models/'
const ANTHROPIC = 'https://platform.claude.com/docs/en/models/'

const VERIFIED_MODELS: Readonly<Record<string, Omit<AiModelMetadata, 'provider' | 'model'>>> = Object.freeze({
  'openai:gpt-6-astra': {
    contextWindowTokens: 1_050_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output', 'reasoning'],
    laylaFlowCapabilities: ['chat', 'vision', 'structured_output', 'reasoning'],
    availability: 'active', metadataVerified: true, sourceUrl: OPENAI + 'gpt-6-astra', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
    adapterNote: 'Provider tool calling requires the Responses API; LaylaFlow currently uses Chat Completions for agents.',
  },
  'openai:gpt-6.1-sol': {
    contextWindowTokens: 1_050_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output', 'reasoning'],
    laylaFlowCapabilities: ['chat', 'vision', 'structured_output', 'reasoning'],
    availability: 'active', metadataVerified: true, sourceUrl: OPENAI + 'gpt-6.1-sol', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
    adapterNote: 'Provider tool calling requires the Responses API; LaylaFlow currently uses Chat Completions for agents.',
  },
  'openai:gpt-6.1-terra': {
    contextWindowTokens: 1_050_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output', 'reasoning'],
    laylaFlowCapabilities: ['chat', 'vision', 'structured_output', 'reasoning'],
    availability: 'active', metadataVerified: true, sourceUrl: OPENAI + 'gpt-6.1-terra', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
    adapterNote: 'Provider tool calling requires the Responses API; LaylaFlow currently uses Chat Completions for agents.',
  },
  'openai:gpt-6-luna': {
    contextWindowTokens: 1_050_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output', 'reasoning'],
    laylaFlowCapabilities: ['chat', 'vision', 'structured_output', 'reasoning'],
    availability: 'active', metadataVerified: true, sourceUrl: OPENAI + 'gpt-6-luna', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
    adapterNote: 'Chat Completions tool calling requires reasoning_effort=none; the current LaylaFlow adapter does not set that option.',
  },
  'openai:gpt-4o': {
    contextWindowTokens: 128_000, maxOutputTokens: 16_384,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4o', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4o-2024-08-06': {
    contextWindowTokens: 128_000, maxOutputTokens: 16_384,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4o', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4o-2024-11-20': {
    contextWindowTokens: 128_000, maxOutputTokens: 16_384,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4o', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4o-mini': {
    contextWindowTokens: 128_000, maxOutputTokens: 16_384,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4o-mini', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4o-mini-2024-07-18': {
    contextWindowTokens: 128_000, maxOutputTokens: 16_384,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4o-mini', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4.1-mini': {
    contextWindowTokens: 1_047_576, maxOutputTokens: 32_768,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4.1-mini', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'openai:gpt-4.1-mini-2025-04-14': {
    contextWindowTokens: 1_047_576, maxOutputTokens: 32_768,
    providerCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    laylaFlowCapabilities: ['chat', 'tools', 'vision', 'structured_output'],
    availability: 'deprecated', metadataVerified: true, sourceUrl: OPENAI + 'gpt-4.1-mini', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'anthropic:claude-sonnet-5-5': {
    contextWindowTokens: 1_000_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision'], laylaFlowCapabilities: ['chat', 'tools', 'vision'],
    availability: 'active', metadataVerified: true, sourceUrl: ANTHROPIC + 'sonnet-5-5/overview', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'anthropic:claude-haiku-5-5': {
    contextWindowTokens: 1_000_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision'], laylaFlowCapabilities: ['chat', 'tools', 'vision'],
    availability: 'active', metadataVerified: true, sourceUrl: ANTHROPIC + 'haiku-5-5/overview', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'anthropic:claude-opus-5-5': {
    contextWindowTokens: 1_000_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision'], laylaFlowCapabilities: ['chat', 'tools', 'vision'],
    availability: 'active', metadataVerified: true, sourceUrl: 'https://platform.claude.com/docs/en/models/overview', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
  'anthropic:claude-sonnet-4-6': {
    contextWindowTokens: 1_000_000, maxOutputTokens: 128_000,
    providerCapabilities: ['chat', 'tools', 'vision'], laylaFlowCapabilities: ['chat', 'tools', 'vision'],
    availability: 'active', metadataVerified: true, sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/context-windows', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT, adapterNote: null,
  },
})

const EMBEDDING_MODELS: Readonly<Record<string, Omit<AiEmbeddingMetadata, 'provider' | 'model'>>> = Object.freeze({
  'openai:text-embedding-3-small': {
    maxInputTokens: 8_192, dimensions: 1_536, knowledgeBaseCompatible: true, metadataVerified: true,
    sourceUrl: 'https://developers.openai.com/api/docs/guides/embeddings', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
  },
  'openai:text-embedding-3-large': {
    maxInputTokens: 8_192, dimensions: 3_072, knowledgeBaseCompatible: false, metadataVerified: true,
    sourceUrl: 'https://developers.openai.com/api/docs/guides/embeddings', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
  },
  'openai:text-embedding-ada-002': {
    maxInputTokens: 8_192, dimensions: 1_536, knowledgeBaseCompatible: true, metadataVerified: true,
    sourceUrl: 'https://developers.openai.com/api/docs/guides/embeddings', verifiedAt: AI_MODEL_CATALOG_REVIEWED_AT,
  },
})

export const AI_MODEL_TASK_PROFILES: Readonly<Record<AiModelTask, AiModelTaskProfile>> = Object.freeze({
  agent: { task: 'agent', label: 'Agent runs', requiredCapabilities: ['chat', 'tools'], maxInputTokens: 120_000, maxOutputTokens: 16_000, description: 'Requires tool calling supported by LaylaFlow’s current provider adapter.' },
  workflow: { task: 'workflow', label: 'Workflow AI nodes', requiredCapabilities: ['chat'], maxInputTokens: 64_000, maxOutputTokens: 8_192, description: 'Single model call inside a workflow execution.' },
  rag: { task: 'rag', label: 'RAG answers', requiredCapabilities: ['chat'], maxInputTokens: 32_000, maxOutputTokens: 4_096, description: 'Retrieval context and the user query share this input budget.' },
  workflow_generation: { task: 'workflow_generation', label: 'Workflow generation and explanation', requiredCapabilities: ['chat'], maxInputTokens: 64_000, maxOutputTokens: 8_192, description: 'Generated workflow definitions and explanations.' },
  execution_diagnosis: { task: 'execution_diagnosis', label: 'Execution diagnosis', requiredCapabilities: ['chat'], maxInputTokens: 32_000, maxOutputTokens: 4_096, description: 'Failure evidence is bounded before it reaches the model.' },
  docs_chat: { task: 'docs_chat', label: 'Documentation assistant', requiredCapabilities: ['chat'], maxInputTokens: 16_000, maxOutputTokens: 2_048, description: 'Short answers grounded in the documentation index.' },
  integration: { task: 'integration', label: 'AI connector operations', requiredCapabilities: ['chat'], maxInputTokens: 32_000, maxOutputTokens: 8_192, description: 'AI-backed connector calls use the same model compatibility and token limits.' },
})

const LOCAL_TEST_PROVIDER_METADATA = {
  contextWindowTokens: 128_000, maxOutputTokens: 16_384,
  providerCapabilities: ['chat', 'tools'], laylaFlowCapabilities: ['chat', 'tools'],
  availability: 'active', metadataVerified: true, sourceUrl: null, verifiedAt: null, adapterNote: null,
} as unknown as Omit<AiModelMetadata, 'provider' | 'model'>

export function getAiModelMetadata(provider: string, model: string): AiModelMetadata {
  const normalizedProvider = provider.trim().toLowerCase()
  const normalizedModel = normalizeAiModelId(normalizedProvider, model.trim().toLowerCase())
  const key = `${normalizedProvider}:${normalizedModel}`
  // The loopback test provider is only reachable when the server is explicitly
  // configured with LAYLAFLOW_LOCAL_AI_BASE_URL (CI / local runtime tests); it
  // is a tool-capable chat endpoint with no published limits to verify.
  const metadata = normalizedProvider === 'local' && process.env.LAYLAFLOW_LOCAL_AI_BASE_URL
    ? LOCAL_TEST_PROVIDER_METADATA
    : VERIFIED_MODELS[key]
  return metadata
    ? { provider: normalizedProvider, model: normalizedModel, ...metadata }
    : {
        provider: normalizedProvider, model: normalizedModel, contextWindowTokens: null, maxOutputTokens: null,
        providerCapabilities: [], laylaFlowCapabilities: [], availability: 'unknown', metadataVerified: false,
        sourceUrl: null, verifiedAt: null, adapterNote: 'No verified capability record is available for this model.',
      }
}

export function getAiEmbeddingMetadata(provider: string, model: string): AiEmbeddingMetadata | null {
  const normalizedProvider = provider.trim().toLowerCase()
  const normalizedModel = model.trim().toLowerCase()
  const key = `${normalizedProvider}:${normalizedModel}`
  const metadata = EMBEDDING_MODELS[key]
  return metadata ? { provider: normalizedProvider, model: normalizedModel, ...metadata } : null
}

export function listAiEmbeddingModels(): AiEmbeddingMetadata[] {
  return Object.entries(EMBEDDING_MODELS).map(([key, metadata]) => {
    const separator = key.indexOf(':')
    return { provider: key.slice(0, separator), model: key.slice(separator + 1), ...metadata }
  })
}

export function checkAiModelTask(input: {
  provider: string
  model: string
  task: AiModelTask
  estimatedInputTokens: number
  maxOutputTokens: number
}): { ok: true } | { ok: false; code: string; message: string } {
  const profile = AI_MODEL_TASK_PROFILES[input.task]
  if (!profile) return { ok: false, code: 'AI_MODEL_TASK_UNSUPPORTED', message: 'This AI task is not supported by the model policy.' }
  const estimatedInputTokens = Math.trunc(input.estimatedInputTokens)
  const maxOutputTokens = Math.trunc(input.maxOutputTokens)
  if (!Number.isSafeInteger(estimatedInputTokens) || estimatedInputTokens < 0 || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 0) {
    return { ok: false, code: 'AI_MODEL_TOKEN_ESTIMATE_INVALID', message: 'The estimated model token budget is invalid.' }
  }
  if (estimatedInputTokens > profile.maxInputTokens) {
    return { ok: false, code: 'AI_TASK_INPUT_LIMIT', message: `This ${profile.label.toLowerCase()} request exceeds the ${profile.maxInputTokens.toLocaleString()} input-token task limit.` }
  }
  if (maxOutputTokens > profile.maxOutputTokens) {
    return { ok: false, code: 'AI_TASK_OUTPUT_LIMIT', message: `This ${profile.label.toLowerCase()} request exceeds the ${profile.maxOutputTokens.toLocaleString()} output-token task limit.` }
  }
  const metadata = getAiModelMetadata(input.provider, input.model)
  const missingCapabilities = profile.requiredCapabilities.filter(capability => {
    if (capability === 'chat' && !metadata.metadataVerified) return false
    return !metadata.laylaFlowCapabilities.includes(capability)
  })
  if (missingCapabilities.length > 0) {
    const toolsRequired = missingCapabilities.includes('tools')
    return { ok: false, code: toolsRequired ? 'AI_MODEL_TOOLS_UNSUPPORTED' : 'AI_MODEL_CAPABILITY_UNSUPPORTED', message: metadata.adapterNote || `This model does not provide the required LaylaFlow capabilities: ${missingCapabilities.join(', ')}.` }
  }
  if (metadata.contextWindowTokens !== null && estimatedInputTokens + maxOutputTokens > metadata.contextWindowTokens) {
    return { ok: false, code: 'AI_MODEL_CONTEXT_WINDOW_EXCEEDED', message: 'The estimated input and output exceed this model’s context window.' }
  }
  if (metadata.maxOutputTokens !== null && maxOutputTokens > metadata.maxOutputTokens) {
    return { ok: false, code: 'AI_MODEL_OUTPUT_LIMIT', message: 'The requested output exceeds this model’s maximum output-token limit.' }
  }
  return { ok: true }
}
