import type { LoopStepEvent } from './agent-run-trace'
import { runReActLoop, type LLMConfig, type ReActResult, type ToolDef } from './ai-orchestrator'

export interface AgentRunParams {
  config: LLMConfig
  systemPrompt: string
  userMessage: string
  tools?: ToolDef[]
  maxIterations?: number
  context?: Record<string, unknown>
  signal?: AbortSignal
  deadlineAt?: number
  tokenCeiling?: number
  onStep?: (event: LoopStepEvent) => void
  beforeProviderCall?: (iteration: number) => Promise<void>
  usageSink?: (usage: ReActResult['totalTokens']) => void
  initialMessages?: import('./ai-orchestrator').ChatMessage[]
  initialUsage?: ReActResult['totalTokens']
  onCheckpoint?: Parameters<typeof runReActLoop>[0]['onCheckpoint']
}

export async function createAgentRun(params: AgentRunParams): Promise<ReActResult> {
  const { config, systemPrompt, userMessage, tools = [], maxIterations = 10, context, signal, deadlineAt, tokenCeiling, onStep, beforeProviderCall, usageSink, initialMessages, initialUsage, onCheckpoint } = params

  // Tool definitions are request-scoped. Never mutate a global registry for a
  // user request: concurrent agent calls must not inherit each other's tools.
  return runReActLoop({
    config,
    systemPrompt,
    userMessage,
    maxIterations,
    context,
    tools,
    signal,
    deadlineAt,
    tokenCeiling,
    onStep,
    beforeProviderCall,
    usageSink,
    initialMessages,
    initialUsage,
    onCheckpoint,
  })
}
