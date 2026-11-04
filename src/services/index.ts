// Services barrel export
//
// AUDIT-003 fix: this used to re-export an `auth-guard.ts` module that
// duplicated the JWT-verification/AuthContext logic already implemented
// (and actually used by every route) in src/lib/api-handler.ts. It had no
// real callers anywhere in the codebase and was a maintenance hazard — a
// future auth change could easily be made in the dead copy instead of the
// live one. Removed; import AuthContext / auth helpers from
// '@/lib/api-handler' instead.

export { validateWorkflowDAG } from './dag-validator'

export { checkRateLimit, checkUserRateLimit, checkIpRateLimit } from './rate-limiter'
export type { RateLimitResult } from './rate-limiter'

export { encryptCredential, decryptCredentialAsync, isTokenExpiringSoon, generateKey } from './credential-vault'

export { handleIncomingWebhook, generateWebhookSecret } from './webhook-handler'

export { startExecution, replayExecution, cancelExecution, executeNode, runWorkflowExecution } from './execution-engine'

export { register, get, list } from './node-executor-registry'
export type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

export { enqueue, createWorker, getJobStatus, setupCrashRecovery } from './queue-manager'

export { runReActLoop, toToolDefinitions, runRAGPipeline, streamToSSE, AGENT_MAX_ITERATIONS_ERROR } from './ai-orchestrator'
export type { LLMConfig, ReActResult, ChatMessage, ToolCall, ToolDefinition } from './ai-orchestrator'

export { loadIntegrationManifest, list as listIntegrations, listByCategory, getCategories } from './connector-sdk'
export type { IntegrationManifest, InputField, OperationDef, TriggerDef } from './connector-sdk'

export { executeIntegrationOperation } from './integration-manager'

export { embedText, vectorSearch } from './rag-service'

export { createAgentRun } from './agent-service'
export type { AgentRunParams } from './agent-service'


export { renderTemplate, renderObject } from './template-engine'

export { getEnvironments, upsertEnvironment, deleteEnvironment } from './environment-service'


