/** Provider model ID compatibility mapping for retired/deprecated defaults. */
const OPENAI_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  'gpt-4-turbo': 'gpt-4o',
  'gpt-4-turbo-preview': 'gpt-4o',
  'gpt-4-0125-preview': 'gpt-4o',
  'gpt-4-1106-preview': 'gpt-4o',
})

const ANTHROPIC_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  'claude-sonnet-4-20250514': 'claude-sonnet-5-5',
  'claude-sonnet-4-5': 'claude-sonnet-5-5',
  'claude-sonnet-4-5-20250929': 'claude-sonnet-5-5',
  'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
  'claude-3-5-sonnet-20241022': 'claude-sonnet-5-5',
  'claude-3-haiku-20240307': 'claude-haiku-5-5',
  'claude-3-5-haiku-latest': 'claude-haiku-5-5',
  'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
  'claude-3-opus-latest': 'claude-opus-5-5',
  'claude-3-opus-20240229': 'claude-opus-5-5',
  'claude-opus-4-20250514': 'claude-opus-5-5',
  'claude-opus-4-5': 'claude-opus-5-5',
  'claude-opus-4-5-20251101': 'claude-opus-5-5',
})

/**
 * Keep saved workflows and clients using retired IDs from failing at runtime.
 * The normalized ID is also used for reservation attribution and pricing, so
 * the ledger describes the model that actually receives the request.
 */
export function normalizeAiModelId(provider: string, model: string | null | undefined): string {
  const id = typeof model === 'string' ? model.trim() : ''
  if (!id) return id
  const key = provider.trim().toLowerCase()
  if (key === 'openai') return OPENAI_REPLACEMENTS[id] || id
  if (key === 'anthropic') return ANTHROPIC_REPLACEMENTS[id] || id
  return id
}

/** Supported provider ids for single-call workflow AI nodes. */
export const WORKFLOW_AI_PROVIDERS = ['openai', 'anthropic', 'gemini', 'openrouter'] as const
export type WorkflowAiProvider = typeof WORKFLOW_AI_PROVIDERS[number]

const DEFAULT_MODELS: Readonly<Record<Exclude<WorkflowAiProvider, 'openrouter'>, string>> = Object.freeze({
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-5-5',
  gemini: 'gemini-3.5-flash-lite',
})

/**
 * OpenRouter is bring-your-own-key: the customer types the model id and owns the choice. LaylaFlow sets no default,
 * does not price these models and does not track changes OpenRouter makes to them.
 */
export const OPENROUTER_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,127}$/

/** Default model for a provider when a node does not set one. */
export function defaultAiModelId(provider: string | null | undefined): string {
  const key = String(provider || 'openai').trim().toLowerCase()
  return (DEFAULT_MODELS as Record<string, string>)[key] || DEFAULT_MODELS.openai
}
