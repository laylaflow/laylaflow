import { createAgentRun, type AgentRunParams } from '@/services/agent-service'
import type { ChatMessage, LLMConfig, ReActResult } from '@/services/ai-orchestrator'
import {
  AGENT_DEADLINE_ERROR, AGENT_MAX_ITERATIONS_ERROR, AGENT_TOKEN_BUDGET_ERROR,
} from '@/services/ai-orchestrator'
import {
  createProposalTools, JARVIS_LIMITS, JARVIS_SYSTEM_PROMPT, realJarvisDeps,
  type JarvisDeps, type JarvisProposal,
} from '@/services/jarvis-assistant'
import { createCapabilityTools } from '@/services/laypilot-capabilities'
import type { McpToolDefinition } from '@/services/mcp-protocol'
import { LAYLAFLOW_MCP_TOOLS } from '@/services/mcp-tools'

export interface JarvisHistoryTurn { role: 'user' | 'assistant'; content: string }

export interface JarvisTurnInput {
  orgId: string
  userId: string
  projectId?: string | null
  message: string
  history: JarvisHistoryTurn[]
  /** What the person is looking at (built by the server from ids, see jarvis-context.ts). Given to the model as untrusted data. */
  viewContext?: string | null
  /** The person's own saved notes for this message (see laypilot-memory.ts): fixed warning text plus the notes as JSON data. */
  memory?: { systemNote: string; context: unknown } | null
  config: LLMConfig
  /** Most tokens the whole turn may spend (what was reserved against the daily AI budget). */
  tokenCeiling: number
  signal?: AbortSignal
  deps?: JarvisDeps
  /** Replaced in tests; the default runs the shared ReAct tool loop. */
  agentRun?: (params: AgentRunParams) => Promise<ReActResult>
  now?: () => number
  /** The MCP tool set LayPilot reads through. Replaced in tests. */
  capabilitySource?: readonly McpToolDefinition[]
}

export interface JarvisTurnResult {
  reply: string
  proposals: JarvisProposal[]
  usage: ReActResult['totalTokens'] | null
  /** True when the turn stopped early (budget, time or step limit) and the reply says so. */
  truncated: boolean
}

const EARLY_STOP_MESSAGE = 'I ran out of room to finish that. Try a narrower question, for example one workflow or a shorter time window.'

/** The earlier turns the browser sent are untrusted: only plain user/assistant text, capped, newest kept. */
export function sanitizeHistory(history: unknown): JarvisHistoryTurn[] {
  if (!Array.isArray(history)) return []
  const turns: JarvisHistoryTurn[] = []
  for (const item of history) {
    if (!item || typeof item !== 'object') continue
    const { role, content } = item as { role?: unknown; content?: unknown }
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || !content.trim()) continue
    turns.push({ role, content: content.trim().slice(0, JARVIS_LIMITS.maxHistoryChars) })
  }
  return turns.slice(-JARVIS_LIMITS.maxHistoryTurns)
}

export async function runJarvisTurn(input: JarvisTurnInput): Promise<JarvisTurnResult> {
  const proposals: JarvisProposal[] = []
  const deps = input.deps ?? realJarvisDeps
  const proposalTools = createProposalTools(
    { orgId: input.orgId, userId: input.userId, projectId: input.projectId ?? null, now: input.now },
    deps,
    proposals,
  )
  // The same read tools the MCP server serves, limited to the allowlist in laypilot-capabilities.ts. LayPilot's own tools win on a name clash.
  const tools = [
    ...proposalTools,
    ...createCapabilityTools({ orgId: input.orgId, userId: input.userId, memberRole: deps.memberRole }, input.capabilitySource ?? LAYLAFLOW_MCP_TOOLS, new Set(proposalTools.map(tool => tool.name))),
  ]
  // One system message: some providers read only the first. The view block comes last so the rules above it win.
  const basePrompt = input.memory ? `${JARVIS_SYSTEM_PROMPT}\n\n${input.memory.systemNote}` : JARVIS_SYSTEM_PROMPT
  const systemPrompt = input.viewContext ? `${basePrompt}\n\n${input.viewContext.slice(0, 6_000)}` : basePrompt
  // Notes travel as JSON data next to the question (so their text cannot break out of its field), never as part of the rules.
  const userContent = input.memory ? `${input.message}\n\n${JSON.stringify(input.memory.context)}` : input.message
  const initialMessages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...sanitizeHistory(input.history).map(turn => ({ role: turn.role, content: turn.content })),
    { role: 'user', content: userContent },
  ]
  const run = input.agentRun ?? createAgentRun
  let usage: ReActResult['totalTokens'] | null = null
  try {
    const result = await run({
      config: { ...input.config, temperature: 0.2, maxTokens: JARVIS_LIMITS.maxOutputTokens },
      systemPrompt,
      userMessage: userContent,
      initialMessages,
      tools,
      maxIterations: JARVIS_LIMITS.maxIterations,
      tokenCeiling: input.tokenCeiling,
      deadlineAt: Date.now() + 45_000,
      signal: input.signal,
      usageSink: live => { usage = live },
    })
    return { reply: result.finalAnswer.trim().slice(0, 8_000) || 'Done.', proposals, usage: result.totalTokens, truncated: false }
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code || '')
    if (code === AGENT_TOKEN_BUDGET_ERROR || code === AGENT_MAX_ITERATIONS_ERROR || code === AGENT_DEADLINE_ERROR) {
      // Proposals already made are still valid cards; the person decides.
      return { reply: EARLY_STOP_MESSAGE, proposals, usage, truncated: true }
    }
    // Hand the live usage to the caller so it can settle the budget for the requests that did reach the provider.
    ;(error as { jarvisUsage?: unknown }).jarvisUsage = usage
    throw error
  }
}
