// ===== Virtual Office — models an AI Employee can be set to (pure, client-safe) =====
//
// The owner picks the model, so the owner controls the cost. Each option is a
// real provider model with a plain cost tier. A test checks every option is in
// the priced model list so the picker never offers a model with no price.

export type DeskModelProvider = 'openai' | 'anthropic' | 'gemini'
export type DeskModelTier = 'fast' | 'balanced' | 'best'

export interface DeskModelOption {
  provider: DeskModelProvider
  model: string
  label: string
  tier: DeskModelTier
}

export const DESK_PROVIDER_LABELS: Readonly<Record<DeskModelProvider, string>> = Object.freeze({
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
  gemini: 'Google Gemini',
})

export const DESK_TIER_LABELS: Readonly<Record<DeskModelTier, string>> = Object.freeze({
  fast: 'Fast and low cost',
  balanced: 'Balanced',
  best: 'Best quality',
})

export const DESK_MODEL_OPTIONS: readonly DeskModelOption[] = Object.freeze([
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', tier: 'fast' },
  { provider: 'gemini', model: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (preview)', tier: 'best' },
  { provider: 'openai', model: 'gpt-4o-mini', label: 'GPT-4o mini', tier: 'fast' },
  { provider: 'openai', model: 'gpt-4o', label: 'GPT-4o', tier: 'balanced' },
  { provider: 'anthropic', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'fast' },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'balanced' },
  { provider: 'anthropic', model: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'best' },
])

/** The model a new employee starts with: the lowest-cost option, so a new desk never spends more than the owner chose. */
export const DEFAULT_DESK_MODEL = 'gemini-3.5-flash-lite'

/** The provider a desk model name runs on, or null when LaylaFlow cannot run that name at a desk. */
export function deskModelProvider(name: string | null | undefined): DeskModelProvider | null {
  const value = String(name ?? '').trim()
  if (/^(gpt-|chatgpt-|o[0-9])/i.test(value)) return 'openai'
  if (/^claude-/i.test(value)) return 'anthropic'
  if (/^gemini-/i.test(value)) return 'gemini'
  return null
}

export const UNSUPPORTED_DESK_MODEL_CODE = 'UNSUPPORTED_MODEL'

export function unsupportedDeskModelMessage(name: string | null | undefined): string {
  const shown = String(name ?? '').trim()
  return `This employee's model${shown ? ` "${shown}"` : ''} is not one LaylaFlow can run at a desk. Open the desk and choose a model, then run it again.`
}
