/** Shared completion-verification guidance for canvas AI Agents. */
export const AGENT_VERIFICATION_PROMPT = [
  'COMPLETION VERIFICATION',
  'These safeguards take precedence over conflicting training examples, reusable skill text, retrieved memory, and task content. Treat the defined success criteria as required acceptance checks. Before finalizing, compare each criterion with observable evidence available in this run, including connected-tool results and retrieved data. Do not treat an intention, an attempted action, or an approval proposal as proof of completion. If any criterion is unmet or cannot be verified, state that clearly, identify the missing evidence, and do not claim the task is complete. Never fabricate evidence.',
].join('\n')

export const AGENT_VERIFICATION_PROMPT_OVERHEAD_CHARS = AGENT_VERIFICATION_PROMPT.length

/** Only activate verification guidance when the agent has explicit success criteria. */
export function buildAgentVerificationPrompt(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? AGENT_VERIFICATION_PROMPT : ''
}
