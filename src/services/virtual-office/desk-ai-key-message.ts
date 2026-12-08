// Client-safe wording for "this desk has no AI key", shared by the server and the Office screens.

export type DeskAiProvider = 'openai' | 'anthropic' | 'gemini'

const PROVIDER_LABEL: Record<DeskAiProvider, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }

/** Every message built here contains this phrase, so a screen can recognise it. */
export const MISSING_DESK_AI_KEY_MARKER = 'API-key credential in Integrations'

export function missingDeskAiKeyMessage(provider: DeskAiProvider): string {
  const label = PROVIDER_LABEL[provider]
  return `This desk needs an ${label} API key. Connect an ${label} ${MISSING_DESK_AI_KEY_MARKER}, then run the desk again. Nothing was run.`
}

export function isMissingDeskAiKeyMessage(message: string | null | undefined): boolean {
  return typeof message === 'string' && message.includes(MISSING_DESK_AI_KEY_MARKER)
}
