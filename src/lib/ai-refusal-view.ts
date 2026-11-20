import type { AppPage } from '@/lib/types'

/**
 * Plain-language view of why an AI request was refused or stopped (budget, model policy, agent policy).
 * Pure so it can be unit tested. Unknown codes return null so the caller falls back to the server message;
 * the server's own message is never replaced when we have nothing better to say.
 */
export interface RefusalView {
  title: string
  why: string
  next: string
  /** Settings page that can fix it, only offered to people who can open it. */
  fixPage?: AppPage
  fixLabel?: string
  /** Who has to act, so a member knows to ask an admin instead of hunting for a setting. */
  adminOnly: boolean
}

const BUDGET = 'Your organization has a daily limit on AI usage, and today\'s limit has been used or reserved by other runs.'
const TABLE: Record<string, RefusalView> = {
  AI_DAILY_BUDGET_EXCEEDED: { title: 'Daily AI budget reached', why: BUDGET, next: 'Try again tomorrow, wait for running jobs to finish, or ask an admin to raise the daily limit.', fixPage: 'ai-governance', fixLabel: 'Open AI Governance', adminOnly: true },
  AI_MODEL_NOT_ALLOWED: { title: 'This model is not allowed', why: 'Your organization\'s model policy does not permit the model you picked.', next: 'Choose a model your policy allows, or ask an admin to allow this one.', fixPage: 'ai-model-policy', fixLabel: 'Open Model Policy', adminOnly: true },
  AI_MODEL_UNPRICED: { title: 'This model has no known price', why: 'A per-request cost ceiling is set, and the system cannot check a model it has no price for.', next: 'Choose a model with a known price, or ask an admin to remove the cost ceiling.', fixPage: 'ai-model-policy', fixLabel: 'Open Model Policy', adminOnly: true },
  AI_MODEL_OVER_COST_CEILING: { title: 'This request would cost too much', why: 'The estimated cost is above your organization\'s per-request ceiling.', next: 'Use a cheaper model or a shorter request, or ask an admin to raise the ceiling.', fixPage: 'ai-model-policy', fixLabel: 'Open Model Policy', adminOnly: true },
  AI_MODEL_POLICY_UNAVAILABLE: { title: 'Model policy could not be checked', why: 'The policy could not be read, so the request was blocked to be safe. Nothing was run and nothing was charged.', next: 'Try again in a minute. If it keeps happening, contact support.', adminOnly: false },
  AI_MODEL_NO_CREDENTIAL: { title: 'No key for this model\'s provider', why: 'There is no provider key available for the model you picked.', next: 'Enter an API key for that provider and run again.', adminOnly: false },
  AI_MODEL_PROVIDER_NOT_PERMITTED: { title: 'Provider not supported for routing', why: 'Model routing supports OpenAI and Anthropic models only.', next: 'Choose an OpenAI or Anthropic model.', adminOnly: false },
  AI_MODEL_INVALID: { title: 'Model not recognised', why: 'The model name is not valid.', next: 'Check the model name and try again.', adminOnly: false },
  AGENT_POLICY_MAX_ITERATIONS: { title: 'Too many steps requested', why: 'Your organization limits how many steps an agent run may take.', next: 'Lower "max iterations", or ask an admin to raise the limit.', fixPage: 'agent-tool-policy', fixLabel: 'Open Agent Tool Policy', adminOnly: true },
  AGENT_POLICY_MCP_DISABLED: { title: 'MCP tools are switched off', why: 'Your organization has disabled MCP tools for agents.', next: 'Run without MCP servers, or ask an admin to enable them.', fixPage: 'agent-tool-policy', fixLabel: 'Open Agent Tool Policy', adminOnly: true },
  AGENT_POLICY_INTEGRATION_DENIED: { title: 'An integration is not allowed', why: 'Your organization\'s agent tool policy does not allow one of the selected integrations.', next: 'Deselect that integration, or ask an admin to allow it.', fixPage: 'agent-tool-policy', fixLabel: 'Open Agent Tool Policy', adminOnly: true },
  AGENT_MEMORY_DISABLED: { title: 'Agent memory is off', why: 'Memory is not enabled for this organization.', next: 'Run without memory, or ask an admin to enable it.', adminOnly: true },
  AGENT_DELEGATION_DISABLED: { title: 'Sub-agents are off', why: 'Delegation is not enabled for this organization.', next: 'Run without delegation, or ask an admin to enable it.', adminOnly: true },
  EXECUTION_LIMIT_REACHED: { title: 'The run hit its step limit', why: 'The agent used all its allowed steps before finishing.', next: 'Ask for something smaller, or raise "max iterations" within your policy.', adminOnly: false },
  PROVIDER_OUTCOME_UNKNOWN: { title: 'Provider request outcome unknown', why: 'The connection ended before FlowPilot received a provider response. The provider may still have processed and charged the request, so automatic failover was stopped to avoid a duplicate request.', next: 'Check the provider usage dashboard before retrying. If no request appears, try again; if it does, wait for its usage to reconcile.', adminOnly: false },
  RUN_INTERRUPTED: { title: 'Agent run interrupted', why: 'The process running this request was closed before it could finish. Its late result was discarded to protect the run history.', next: 'Start the request again. Any earlier read-only tool calls may have run, but no automatic replay was attempted.', adminOnly: false },
  RUN_STATE_UNAVAILABLE: { title: 'Agent run state unavailable', why: 'FlowPilot could not confirm that this run still owns its execution lease, so it stopped rather than continuing without a reliable state check.', next: 'Try again in a moment. If the problem continues, contact your administrator.', adminOnly: false },
}

export function describeRefusal(code: unknown): RefusalView | null {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(TABLE, code) ? TABLE[code] : null
}

/** The `code` the API put in an error body, if any. Never trusts the shape. */
export function refusalCodeOf(error: unknown): string | null {
  const body = (error as { body?: unknown } | null)?.body
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined
  return typeof code === 'string' ? code : null
}

/** Short label for a stored run error code in the history list; falls back to the raw code. */
export function refusalLabel(code: string | null | undefined): string | null {
  if (!code) return null
  return describeRefusal(code)?.title ?? code
}
