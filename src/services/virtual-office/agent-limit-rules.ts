// ===== Virtual Office — an agent's monthly spending limit (pure, client-safe) =====
//
// The owner sets a monthly cost limit for an agent and may pick a cheaper fallback model.
//   under the limit                      the agent runs on its own model
//   at the limit, up to 150% of it       the agent runs on the fallback model (stops if none is set)
//   at 150% of the limit or more         the agent stops until next month or until the limit is raised
// Amounts are kept in millionths of a US dollar so small calls are never rounded away.

import { deskModelProvider } from './desk-model-options'

/** How far past the limit the fallback model may keep spending, as a share of the limit. */
export const FALLBACK_ALLOWANCE = 0.5

export const AGENT_BUDGET_REACHED_CODE = 'AGENT_BUDGET_REACHED'

export type AgentBudgetDecision =
  | { action: 'run' }
  | { action: 'fallback'; model: string }
  | { action: 'stop'; message: string }

const MICRO = 1_000_000

export function usdToMicrousd(usd: number): number {
  return Math.round(usd * MICRO)
}

export function microusdToUsd(microusd: number): number {
  return Math.round((microusd / MICRO) * 100) / 100
}

/** First day of the current calendar month in UTC, as YYYY-MM-DD. */
export function monthStartUtc(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`
}

export function decideAgentBudget(input: { agentName: string; budgetMicrousd: number | null; spentMicrousd: number; fallbackModel: string | null }): AgentBudgetDecision {
  const { budgetMicrousd, spentMicrousd, fallbackModel } = input
  if (budgetMicrousd === null) return { action: 'run' }
  if (spentMicrousd < budgetMicrousd) return { action: 'run' }
  const ceiling = budgetMicrousd * (1 + FALLBACK_ALLOWANCE)
  const budget = `$${microusdToUsd(budgetMicrousd).toFixed(2)}`
  const fallbackUsable = Boolean(fallbackModel) && deskModelProvider(fallbackModel) !== null
  if (fallbackUsable && spentMicrousd < ceiling) return { action: 'fallback', model: String(fallbackModel) }
  const reason = fallbackUsable
    ? `${input.agentName} used the ${budget} monthly limit and the fallback model's extra allowance.`
    : `${input.agentName} used the ${budget} monthly limit and no fallback model is set.`
  return { action: 'stop', message: `${reason} It will not run again until next month. Raise its limit in the desk settings to continue.` }
}
