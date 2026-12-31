// ===== Page Types =====
export type AppPage =
  | 'login'
  | 'register'
  | 'forgot-password'
  | 'dashboard'
  | 'product-docs'
  | 'product-docs-management'
  | 'marketplace'
  | 'marketplace-studio'
  | 'office'
  | 'project'
  | 'canvas'
  | 'execution-history'
  | 'execution-detail'
  | 'ai-operations'
  | 'approval-inbox'
  | 'webhooks'
  | 'agent-playground'
  | 'api-tokens'
  | 'mcp-servers'
  | 'ai-governance'
  | 'workflow-governance'
  | 'agent-memory'
  | 'ai-model-policy'
  | 'agent-tool-policy'
  | 'integrations'
  | 'connector-health'
  | 'credentials'
  | 'knowledge-base'
  | 'automation-hub'
  | 'data-stores'
  | 'variables'
  | 'git-sync'
  | 'conversations'
  | 'org-settings'
  | 'upgrade'
  | 'billing'
  | 'operator-app-requests'
  | 'profile'

// ===== Workflow Types =====
export interface WorkflowNode {
  id: string
  type: NodeType
  position: { x: number; y: number }
  data: Record<string, unknown>
}

export type NodeType =
  | 'trigger'
  | 'action'
  | 'condition'
  | 'loop'
  | 'ai_agent'
  | 'wait'
  | 'merge'
  | 'sub_workflow'
  | 'transform'
  | 'http_request'
  | 'set_variable'
  | 'code'
  | 'javascript'
  | 'python'
  | 'delay'
  | 'webhook_trigger'
  | 'manual_trigger'
  | 'schedule_trigger'
  | 'event_trigger'
  | 'form_trigger'
  | 'email_trigger'
  | 'error_trigger'
  | 'whatsapp_trigger'
  | 'payment_trigger'
  | 'rss_trigger'
  | 'subworkflow_trigger'
  | 'conversation_trigger'
  | 'slack_message'
  | 'openai_completion'
  | 'rag_query'
  | 'format_social'
  | 'gmail_send'
  | 'spreadsheet'
  | 'github'
  | 'calendar_event'
  | 'zendesk_ticket'
  | 'freshdesk_ticket'
  | 'helpscout_conversation'
  | 'data_store'
  | 'respond_to_webhook'
  | 'file'
  | 'convert'
  | 'glass_node'
  | 'router'
  | 'iterator'
  | 'aggregator'
  | 'formula'
  | 'mapper'
  | 'human_approval'
  | 'manual_handoff'
  | 'custom_connector'
  | 'mcp_tool'
  | 'chat_model'
  | 'memory'
  | 'tool'
  | 'whatsapp_message'
  | 'integration_action'
  | 'data_compare'
  | 'noop'
  | 'debug'
  | 'jarvis_trigger'

export interface WorkflowEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string
  targetHandle?: string
  label?: string
  /** How the user bent this connection's curve on the canvas. Absent or (0, 0) means the default curve. */
  controlOffset?: { x: number; y: number }
}

export interface WorkflowDefinition {
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
  variables: WorkflowVariable[]
  /** Sticky notes and group frames. Never executed or validated; see src/lib/annotations.ts. */
  annotations?: WorkflowAnnotation[]
  /** AI agent steps with no tier of their own run on this tier (Fast, Balanced or Reasoning). */
  defaultModelTier?: 'fast' | 'balanced' | 'reasoning'
}

export interface WorkflowAnnotation {
  id: string
  kind: 'note' | 'group'
  x: number
  y: number
  width: number
  height: number
  /** Note text, or the frame title. */
  text: string
  color: string
  /** Groups only: folded to a small pill that hides the steps inside. A view setting, never executed. */
  collapsed?: boolean
  /** Groups only: ids of the steps hidden while folded, captured when it was folded. */
  members?: string[]
}

export interface WorkflowVariable {
  id: string
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array'
  defaultValue: unknown
}

// ===== Execution Types =====
export type ExecutionStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'timeout' | 'cancelled'
export type NodeExecutionStatus = 'pending' | 'running' | 'waiting' | 'success' | 'error' | 'skipped' | 'timeout'

export interface Execution {
  id: string
  workflowId: string
  triggeredBy: string
  triggerData: Record<string, unknown>
  status: ExecutionStatus
  context: Record<string, unknown>
  currentNodeId: string | null
  /** What a waiting run waits for: 'delay', 'iterator', 'breakpoint'; null otherwise. */
  waitKind?: string | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  createdAt: string
  replayOf?: string | null
  workflow?: WorkflowSummary
}

export interface NodeExecution {
  id: string
  executionId: string
  nodeId: string
  nodeType: NodeType
  integrationId: string | null
  status: NodeExecutionStatus
  input: Record<string, unknown>
  output: Record<string, unknown>
  error: { message: string; code?: string; stack?: string; retryable?: boolean; [key: string]: unknown } | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  retryCount: number
  maxRetries: number
}

// ===== Integration Types =====
export interface Integration {
  id: string
  key: string
  name: string
  description: string
  category: IntegrationCategory
  operations: IntegrationOperation[]
  triggers: IntegrationTrigger[]
  logoUrl: string
  isActive: boolean
  isPremium: boolean
  authTypes?: AuthType[]
  oauthManaged?: boolean
  /** False when the server has no client ID/secret for this provider yet, so OAuth cannot start. */
  oauthConfigured?: boolean
  /** True only when this app has been run against the real provider. Absent or false means not yet verified live. */
  liveVerified?: boolean
  /** Per-connection metadata fields the user must fill in when creating a
   *  credential for this integration (e.g. Shopify shop domain, Jira site,
   *  QuickBooks clientId/clientSecret/refreshToken/realmId). Read from the
   *  connector-sdk manifest; the credential form renders these and stores
   *  them in the encrypted credential data so they reach the connector at
   *  runtime via ctx.auth. */
  inputFields?: IntegrationInputField[]
}

export type IntegrationCategory =
  | 'messaging'
  | 'crm'
  | 'database'
  | 'ai'
  | 'storage'
  | 'marketing'
  | 'analytics'
  | 'utility'
  | 'developer'
  | 'communication'
  | 'ecommerce'
  | 'accounting'
  | 'productivity'
  | 'social'
  | 'lead_generation'

export interface IntegrationInputField {
  name: string
  type: string
  label: string
  required?: boolean
  options?: string[]
  placeholder?: string
  description?: string
}

export interface IntegrationOperation {
  key: string
  name: string
  description: string
  inputs: IntegrationInputField[] | Record<string, string>
  outputs: Record<string, string>
  runtimeAvailable?: boolean
  runtimeInputMode?: 'payload'
  /** Heading the operation picker lists it under (for apps with many operations). */
  group?: string
}

export interface IntegrationTrigger {
  key: string
  name: string
  description: string
  outputs: Record<string, string>
}

// ===== Credential Types =====
export type AuthType = 'none' | 'oauth2' | 'api_key' | 'basic_auth' | 'bearer_token'

export interface Credential {
  id: string
  projectId: string
  integrationId: string
  name: string
  authType: AuthType
  isValid: boolean
  lastTestedAt: string | null
  lastError: string | null
  createdAt: string
  tokenExpiresAt?: string | null
  expiryAlertSent7d?: boolean
  expiryAlertSent24h?: boolean
  lastTokenRefreshAt?: string | null
  tokenRefreshError?: string | null
}

// ===== Knowledge Base Types =====
export interface KnowledgeBaseItem {
  id: string
  projectId: string
  source: string
  sourcePath: string
  chunkIndex: number
  chunkCount: number
  content: string
  tags: string[]
  status: 'processing' | 'ready' | 'error'
  createdAt: string
}

// ===== Organization Types =====
export interface Organization {
  id: string
  name: string
  slug: string
  plan: 'free' | 'pro' | 'enterprise'
}

export interface OrgMember {
  id: string
  /** The auth user's uuid. Pending invitations have not been claimed yet: null. */
  userId: string | null
  email: string
  displayName: string
  avatarUrl: string
  role: 'owner' | 'admin' | 'member' | 'viewer'
  status: 'active' | 'invited' | 'suspended'
  /** Pending invitations expire 14 days after issue (null: pre-policy rows). */
  expiresAt: string | null
  lastSeenAt: string | null
}

// ===== Summary Types =====
export interface WorkflowSummary {
  id: string
  name: string
  description: string
  projectId: string
  isActive: boolean
  isValid: boolean
  version: number
  /** The draft revision production serves (null = never published). */
  publishedVersion: number | null
  updatedAt: string
}

export interface ProjectSummary {
  id: string
  name: string
  description: string
  workflowCount: number
  updatedAt: string
}

// ===== Node Category Config =====
export interface NodeCategory {
  label: string
  icon: string
  nodeTypes: NodeTypeConfig[]
}

export interface NodeTypeConfig {
  type: NodeType
  label: string
  description: string
  icon: string
  color: string
  defaultData: Record<string, unknown>
  inputs?: string[]
  outputs?: string[]
  /** Selects the shared property editor used by this canonical node definition. */
  editor: 'trigger' | 'action' | 'condition' | 'ai' | 'memory' | 'tool' | 'transform' | 'code' | 'loop' | 'wait' | 'merge' | 'delay' | 'advanced' | 'integration'
  /** Hidden from the palette while retained for legacy workflow compatibility. */
  hidden?: boolean
}

// ===== Dashboard Stats =====
export interface PlatformTemplate {
  id: string
  name: string
  description: string
  category: string
  tags: string[]
  isFeatured: boolean
  isPublic: boolean
  installCount: number
  definition: WorkflowDefinition
  createdAt: string
}

export interface CustomConnector {
  id: string
  name: string
  key: string
  description: string
  baseUrl: string
  authType: 'none' | 'api_key' | 'bearer_token' | 'basic_auth'
  operations: Array<{ key: string; name: string; method: string; path: string; inputSchema: Record<string, string> }>
  status: 'draft' | 'published' | 'disabled'
  version: number
  createdAt: string
  updatedAt: string
}

export interface Schedule {
  id: string
  workflowId: string
  cron: string
  timezone: string
  enabled: boolean
  nextRunAt: string | null
  lastRunAt: string | null
}

export interface Approval {
  id: string
  executionId: string
  nodeId: string
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled'
  message: string
  requestedBy: string | null
  approverId: string | null
  expiresAt: string | null
  resolvedAt: string | null
  createdAt: string
}

export interface Contact {
  id: string
  name: string
  email: string
  phone: string
  metadata: Record<string, unknown>
  updatedAt: string
}

export interface Conversation {
  id: string
  contactId: string
  contactName: string
  channel: 'internal' | 'whatsapp' | 'instagram' | 'messenger' | 'sms' | 'email' | 'telegram'
  status: 'open' | 'pending' | 'closed'
  lastMessageAt: string | null
  projectId?: string | null
  credentialId?: string | null
}

export interface ConversationMessage {
  id: string
  conversationId: string
  direction: 'inbound' | 'outbound' | 'system'
  senderType: 'contact' | 'user' | 'bot' | 'system'
  content: string
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'read'
  createdAt: string
}

export interface DashboardStats {
  totalWorkflows: number
  totalExecutions: number
  successRate: number
  failuresToday: number
  activeWorkflows: number
  totalIntegrations: number
  executionVolume: Array<{ day: string; executions: number }>
}
