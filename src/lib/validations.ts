import { z } from 'zod'
import { checkNewPassword } from '@/lib/password-policy'

// ─── Reusable primitives ───────────────────────────────────

export const IdSchema = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'Invalid identifier')
export const UuidSchema = z.string().uuid()
export const NameSchema = z.string().min(1).max(200).trim()
export const DescriptionSchema = z.string().max(5000).default('')

// ─── Auth ──────────────────────────────────────────────────

export const LoginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
})

const NewPasswordSchema = z.string().superRefine((value, ctx) => {
  const problem = checkNewPassword(value)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})

export const RegisterSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: NewPasswordSchema,
  orgName: z.string().min(1, 'Organization name is required').max(200),
}).superRefine((value, ctx) => {
  const problem = checkNewPassword(value.password, value.email)
  if (problem) ctx.addIssue({ code: 'custom', path: ['password'], message: problem })
})

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: NewPasswordSchema,
})

// ─── Projects ──────────────────────────────────────────────

export const CreateProjectSchema = z.object({
  name: NameSchema,
  description: DescriptionSchema,
})

export const UpdateProjectSchema = z.object({
  name: NameSchema.optional(),
  description: z.string().max(5000).optional(),
})

// ─── Workflows ─────────────────────────────────────────────

export const WorkflowNodeSchema: z.ZodTypeAny = z.lazy(() => z.object({
  id: z.string().min(1).max(100),
  type: z.enum([
    'trigger', 'action', 'condition', 'loop', 'ai_agent',
    'wait', 'merge', 'sub_workflow', 'transform', 'set_variable', 'http_request', 'code', 'javascript', 'python', 'delay', 'respond_to_webhook', 'file', 'convert',
    'webhook_trigger', 'manual_trigger', 'schedule_trigger', 'event_trigger', 'conversation_trigger', 'jarvis_trigger', 'form_trigger', 'email_trigger', 'error_trigger', 'whatsapp_trigger', 'payment_trigger', 'rss_trigger', 'subworkflow_trigger', 'slack_message', 'openai_completion', 'rag_query', 'format_social', 'manual_handoff',
    'gmail_send', 'router', 'iterator', 'aggregator', 'formula', 'mapper', 'human_approval', 'custom_connector', 'mcp_tool', 'spreadsheet', 'github', 'calendar_event', 'zendesk_ticket', 'freshdesk_ticket', 'helpscout_conversation', 'chat_model', 'memory', 'whatsapp_message', 'tool', 'data_store', 'integration_action', 'data_compare',
    // Registered for legacy compatibility: renderable and saveable, but the
    // DAG validator refuses to activate them (no runtime executor).
    'glass_node',
  ]),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
  data: z.record(z.string(), z.unknown()).default({}).refine((value) => JSON.stringify(value).length <= 200_000, { message: 'Node data exceeds 200 KB' }),
}))

export const WorkflowEdgeSchema: z.ZodTypeAny = z.lazy(() => z.object({
  id: z.string().min(1).max(100),
  source: z.string().min(1).max(100),
  target: z.string().min(1).max(100),
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
  label: z.string().max(200).optional(),
  controlOffset: z.object({
    x: z.number().finite().min(-5000).max(5000),
    y: z.number().finite().min(-5000).max(5000),
  }).optional(),
}))

export const WorkflowVariableSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  type: z.enum(['string', 'number', 'boolean', 'object', 'array']),
  defaultValue: z.unknown().optional(),
})

export const WorkflowAnnotationSchema = z.object({
  id: z.string().min(1).max(100),
  kind: z.enum(['note', 'group']),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(1).max(10_000),
  height: z.number().finite().min(1).max(10_000),
  text: z.string().max(2000),
  color: z.string().max(20),
  collapsed: z.boolean().optional(),
  members: z.array(z.string().min(1).max(100)).max(500).optional(),
})

export const WorkflowDefinitionSchema = z.object({
  nodes: z.array(WorkflowNodeSchema).max(500, 'A workflow may contain at most 500 nodes').default([]),
  edges: z.array(WorkflowEdgeSchema).max(2000, 'A workflow may contain at most 2000 edges').default([]),
  variables: z.array(WorkflowVariableSchema).max(200, 'A workflow may contain at most 200 variables').default([]),
  annotations: z.array(WorkflowAnnotationSchema).max(200, 'A workflow may contain at most 200 notes and groups').optional(),
  defaultModelTier: z.enum(['fast', 'balanced', 'reasoning']).optional(),
}).superRefine((definition, ctx) => {
  const bytes = JSON.stringify(definition).length * 2
  if (bytes > 2 * 1024 * 1024) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Workflow definition exceeds the 2 MiB production limit' })
  }
})

export const CreateWorkflowSchema = z.object({
  projectId: IdSchema,
  name: NameSchema,
  description: DescriptionSchema,
})

/**
 * Per-workflow failure handling, stored under `workflows.settings.onFailure`.
 *  - errorWorkflowId: a fallback workflow in the same organization that runs
 *    once per failed/timeout execution of this workflow.
 *  - notifySlack: false opts this workflow out of the org-level Slack
 *    failure alert (e.g. when the error workflow already reacts).
 */
export const WorkflowFailureSettingsSchema = z.object({
  onFailure: z.object({
    errorWorkflowId: z.string().max(200).regex(/^[A-Za-z0-9_-]+$/, 'Invalid workflow reference').nullable().optional(),
    notifySlack: z.boolean().optional(),
    /** false stops the alert email to the person who started the run. */
    notifyEmail: z.boolean().optional(),
    /** Extra people to email when this workflow fails (at most 5). */
    emailTo: z.array(z.string().trim().toLowerCase().email().max(254)).max(5).optional(),
  }).optional(),
  /** At most this many runs of the workflow at once; more wait their turn (oldest first). null = no limit. */
  concurrency: z.object({ max: z.number().int().min(1).max(50).nullable() }).optional(),
})

export const UpdateWorkflowSchema = z.object({
  name: NameSchema.optional(),
  description: z.string().max(5000).optional(),
  definition: WorkflowDefinitionSchema.optional(),
  isActive: z.boolean().optional(),
  settings: WorkflowFailureSettingsSchema.optional(),
  // The version the editor last loaded or saved. When it is behind the stored version, someone else saved in between
  // and the update is refused with VERSION_CONFLICT instead of silently overwriting their work.
  baseVersion: z.number().int().min(0).optional(),
  // Publish-gate proofs (Track 3). Only consumed by the workflow update
  // route when the inactive → active transition requires them: an explicit
  // confirmation for unguarded external writes, and a fresh authenticator
  // code for money-movement workflows. Both are optional so ordinary
  // updates (rename, deactivate, ungated publish) are unchanged.
  confirmPublish: z.boolean().optional(),
  mfaCode: z.string().max(32).optional(),
})

export const ExecuteWorkflowSchema = z.object({
  triggerData: z.record(z.string(), z.unknown()).default({}).refine((value) => JSON.stringify(value).length <= 500_000, { message: 'Trigger data exceeds 500 KB' }),
  triggerType: z.enum(['manual', 'webhook', 'schedule', 'api']).default('manual'),
  timeoutMs: z.number().int().min(1000).max(300000).optional(),
  /** Manual test runs only: run AI steps on each provider's Fast model. */
  testModels: z.boolean().optional(),
  /** Per-run values for declared workflow variables. Saved defaults are not changed. */
  variableOverrides: z.record(z.string(), z.unknown()).optional(),
})

// The publish endpoint promotes the saved draft to what production serves.
// The proofs match the update route's activation branch (Track 3): explicit
// confirmation for unguarded external writes, a fresh authenticator code for
// money-movement workflows. Both are optional so ordinary publishes work.
export const PublishWorkflowSchema = z.object({
  confirmPublish: z.boolean().optional(),
  mfaCode: z.string().max(32).optional(),
})

// ─── Credentials ───────────────────────────────────────────

export const CreateCredentialSchema = z.object({
  projectId: IdSchema,
  integrationId: z.string().min(1, 'Integration ID is required').max(100),
  name: z.string().min(1, 'Credential name is required').max(200),
  authType: z.enum(['none', 'oauth2', 'api_key', 'basic_auth', 'bearer_token']),
  data: z.record(z.string(), z.unknown()).refine((value) => JSON.stringify(value).length <= 64_000, { message: 'Credential data exceeds 64 KB' }).refine(
    (val) => Object.keys(val).length > 0,
    { message: 'Credential data must not be empty' },
  ).optional(),
  // External secret store reference (Track 3, Gap #3 item 1). When
  // externalStoreId + externalSecretPath are both set, the credential
  // resolves from the named external store at workflow execution time
  // instead of holding the secret in the LaylaFlow database. `data`
  // becomes optional in that mode and is ignored if supplied. The
  // field map is a JSON object whose keys are LaylaFlow credential
  // field names and whose values are provider payload field names.
  externalStoreId: z.string().max(200).optional(),
  externalSecretPath: z.string().max(1000).optional(),
  externalFieldMap: z.record(z.string(), z.string()).refine(
    (val) => Object.keys(val).length <= 100,
    { message: 'externalFieldMap may contain at most 100 mappings' },
  ).optional(),
}).superRefine((value, ctx) => {
  const hasExternal = Boolean(value.externalStoreId && value.externalSecretPath)
  const hasData = Boolean(value.data && Object.keys(value.data as Record<string, unknown>).length > 0)
  if (!hasExternal && !hasData) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Either data or (externalStoreId + externalSecretPath) is required',
      path: ['data'],
    })
  }
  if (value.externalStoreId && !value.externalSecretPath) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'externalSecretPath is required when externalStoreId is set', path: ['externalSecretPath'] })
  }
  if (value.externalSecretPath && !value.externalStoreId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'externalStoreId is required when externalSecretPath is set', path: ['externalStoreId'] })
  }
})

// ─── Webhooks ──────────────────────────────────────────────

export const CreateWebhookSchema = z.object({
  projectId: IdSchema,
  workflowId: IdSchema,
  path: z.string()
    .min(1, 'Path is required')
    .max(200, 'Path too long')
    .regex(/^[a-zA-Z0-9_-]+$/, 'Path must contain only letters, numbers, hyphens, underscores'),
  provider: z.enum(['generic', 'stripe', 'github', 'shopify', 'telegram', 'paypal', 'meta', 'paystack', 'flutterwave']).default('generic'),
  signingSecret: z.string().min(1).max(500).optional(),
  stripeCredentialId: IdSchema.optional(),
  shopifyCredentialId: IdSchema.optional(),
  githubCredentialId: IdSchema.optional(),
  githubOwner: z.string().trim().min(1).max(100).optional(),
  githubRepo: z.string().trim().min(1).max(100).optional(),
  telegramCredentialId: IdSchema.optional(),
  paypalCredentialId: IdSchema.optional(),
  paypalEnvironment: z.enum(['live', 'sandbox']).default('live'),
  eventTypes: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
}).superRefine((value, ctx) => {
  if (value.eventTypes.includes('*') && value.eventTypes.length > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'The wildcard event subscription cannot be combined with specific event names' })
  }
  if (value.provider === 'stripe' && !value.stripeCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['stripeCredentialId'], message: 'Select a saved Stripe API credential to register the endpoint automatically' })
  }
  if (value.provider === 'shopify' && !value.shopifyCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shopifyCredentialId'], message: 'Select a saved Shopify Admin API credential to register subscriptions automatically' })
  }
  if (value.provider === 'shopify' && value.eventTypes.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select at least one Shopify topic (for example orders/create)' })
  }
  if (value.provider === 'shopify' && value.eventTypes.length > 20) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select no more than 20 Shopify topics per endpoint' })
  }
  if (value.provider === 'shopify' && value.eventTypes.some((topic) => topic.includes('*'))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Shopify does not support wildcard topic subscriptions; select explicit topics' })
  }
  if (value.provider === 'github' && !value.githubCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['githubCredentialId'], message: 'Select a saved GitHub bearer-token credential to register the repository hook' })
  }
  if (value.provider === 'github' && (!value.githubOwner || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value.githubOwner) || value.githubOwner.endsWith('.git'))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['githubOwner'], message: 'Enter a valid GitHub user or organization name' })
  }
  if (value.provider === 'github' && (!value.githubRepo || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value.githubRepo) || value.githubRepo === '.' || value.githubRepo === '..' || value.githubRepo.endsWith('.git'))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['githubRepo'], message: 'Enter a valid GitHub repository name' })
  }
  if (value.provider === 'github' && value.eventTypes.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select at least one GitHub event (for example push or pull_request)' })
  }
  if (value.provider === 'github' && value.eventTypes.length > 20) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select no more than 20 GitHub events per endpoint' })
  }
  if (value.provider === 'github' && value.eventTypes.some((event) => event === '*' || event === 'update_id' || !/^[a-z][a-z0-9_]*$/.test(event))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'GitHub webhook events must be explicit event names such as push or pull_request' })
  }
  if (value.provider !== 'stripe' && value.provider !== 'generic' && value.provider !== 'telegram' && value.provider !== 'paypal' && !value.signingSecret) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signingSecret'], message: 'Provider webhooks require the signing secret configured by the provider' })
  }
  if (value.provider === 'generic' && value.signingSecret) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signingSecret'], message: 'Generic webhooks use the generated LaylaFlow secret' })
  }
  if (value.provider === 'stripe' && value.signingSecret) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signingSecret'], message: 'Stripe signing secrets are generated by Stripe during endpoint registration' })
  }
  if (value.provider !== 'stripe' && value.stripeCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['stripeCredentialId'], message: 'Stripe credentials can only be used for Stripe endpoints' })
  }
  if (value.provider !== 'shopify' && value.shopifyCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['shopifyCredentialId'], message: 'Shopify credentials can only be used for Shopify endpoints' })
  }
  if (value.provider !== 'github' && (value.githubCredentialId || value.githubOwner || value.githubRepo)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['githubCredentialId'], message: 'GitHub repository settings can only be used for GitHub endpoints' })
  }
  if (value.provider === 'paypal' && !value.paypalCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paypalCredentialId'], message: 'Select a saved PayPal app credential with client ID and client secret' })
  }
  if (value.provider === 'paypal' && value.eventTypes.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select at least one PayPal event type' })
  }
  if (value.provider !== 'paypal' && value.paypalCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['paypalCredentialId'], message: 'PayPal credentials can only be used for PayPal endpoints' })
  }
  if (value.provider === 'telegram' && !value.telegramCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['telegramCredentialId'], message: 'Select a saved Telegram bot credential to register the webhook' })
  }
  if (value.provider === 'telegram' && value.eventTypes.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select at least one Telegram update type (for example message or callback_query)' })
  }
  if (value.provider === 'telegram' && value.eventTypes.length > 20) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Select no more than 20 Telegram update types per endpoint' })
  }
  if (value.provider === 'telegram' && value.eventTypes.some((event) => event === '*' || event === 'update_id' || !/^[a-z][a-z0-9_]*$/.test(event))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventTypes'], message: 'Telegram update types must be explicit names such as message or callback_query' })
  }
  if (value.provider === 'telegram' && value.signingSecret && !/^[A-Za-z0-9_-]{1,256}$/.test(value.signingSecret)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['signingSecret'], message: 'Telegram secret token must contain 1–256 letters, numbers, underscores, or hyphens' })
  }
  if (value.provider !== 'telegram' && value.telegramCredentialId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['telegramCredentialId'], message: 'Telegram credentials can only be used for Telegram endpoints' })
  }
})


// ─── Environments ──────────────────────────────────────────

export const CreateEnvironmentSchema = z.object({
  projectId: IdSchema,
  name: z.string().trim().min(1).max(100).optional(),
  key: z.string()
    .min(1, 'Key is required')
    .max(100, 'Key too long')
    .regex(/^[A-Z][A-Z0-9_]*$/, 'Key must be UPPER_SNAKE_CASE'),
  value: z.string().min(1, 'Value is required'),
  isSecret: z.boolean().default(false),
})

export const UpdateEnvironmentSchema = z.object({
  value: z.string().min(1, 'Value is required').optional(),
  isSecret: z.boolean().optional(),
})

// ─── Knowledge Base ────────────────────────────────────────

export const CreateKnowledgeBaseSchema = z.object({
  projectId: IdSchema,
  credentialId: IdSchema.optional(),
  source: z.enum(['upload', 'url', 'text']),
  sourcePath: z.string().min(1, 'Source path is required').max(500),
  content: z.string().min(1, 'Content is required').max(200_000).optional(),
  /** A .docx or .xlsx file as base64 (2 MB file limit). The server extracts the text. Send this or content, not both. */
  fileBase64: z.string().min(1).max(2_800_000).optional(),
  tags: z.array(z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Tags must be lowercase slugs')).max(20).default([]).refine((tags) => new Set(tags).size === tags.length, { message: 'Tags must be unique' }),
  /** Replace this existing document with the new text (the old one is removed only after the new one is saved). */
  replaceDocumentId: z.string().regex(/^doc-[0-9a-f-]{36}$/, 'Invalid document id').optional(),
}).refine((value) => (value.content === undefined) !== (value.fileBase64 === undefined), { message: 'Send either text content or a file, not both', path: ['content'] })

// ─── Organizations ─────────────────────────────────────────

export const UpdateOrgSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  settings: z.record(z.string(), z.unknown()).optional().refine((value) => JSON.stringify(value ?? null).length <= 64_000, { message: 'Organization settings exceed 64 KB' }),
  require_mfa: z.boolean().optional(),
  require_sso: z.boolean().optional(),
})

export const InviteMemberSchema = z.object({
  email: z.string().email('Invalid email address'),
  role: z.enum(['admin', 'member', 'viewer']),
})

// ─── Workflow marketplace ──────────────────────────────────────────────────
// The schema names use the workflow-marketplace prefix to stay distinct from
// the connector marketplace schemas.

const MarketplaceSlugSchema = z.string()
  .regex(/^[a-z0-9][a-z0-9-]{2,60}$/, 'Use 3-61 lowercase letters, numbers or dashes, starting with a letter or number')

export const CreateMarketplaceListingSchema = z.object({
  sourceWorkflowId: z.string().min(1).max(100),
  slug: MarketplaceSlugSchema.optional(),
  title: z.string().trim().min(1).max(120),
  tagline: z.string().trim().max(200).default(''),
  descriptionMd: z.string().max(20000).default(''),
  category: z.string().trim().min(1).max(60).default('Automation'),
  tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
  pricingModel: z.enum(['free', 'one_time']).default('free'),
  priceNgnKobo: z.number().int().positive().max(100_000_000_000).optional(),
  priceUsdCents: z.number().int().positive().max(10_000_000_000).optional(),
})

export const CreateMarketplaceVersionSchema = z.object({
  sourceWorkflowId: z.string().min(1).max(100),
  changelog: z.string().max(2000).default(''),
})

export const PublishMarketplaceVersionSchema = z.object({
  listingId: z.string().min(1).max(100),
  versionId: z.string().min(1).max(100),
  approve: z.boolean(),
  notes: z.string().max(2000).optional(),
})

export const MarketplaceCheckoutSchema = z.object({
  currency: z.enum(['NGN', 'USD']).default('NGN'),
})

export const InstallMarketplacePurchaseSchema = z.object({
  projectId: z.string().min(1).max(100),
  name: z.string().trim().max(120).optional(),
})

export const MarketplacePayoutAccountSchema = z.object({
  paystackRecipientCode: z.string().trim().regex(/^[A-Za-z0-9_-]{3,100}$/, 'That does not look like a Paystack recipient code').optional(),
  paystackBankName: z.string().trim().max(120).optional(),
  stripeConnectAccountId: z.string().trim().regex(/^acct_[A-Za-z0-9]{8,60}$/, 'That does not look like a Stripe Connect account id').optional(),
})

export const RequestCreatorPayoutSchema = z.object({
  currency: z.enum(['NGN', 'USD']),
})

export const UpdateMemberRoleSchema = z.object({
  role: z.enum(['admin', 'member', 'owner', 'viewer']),
})

// Membership row ids are database-generated text ('member-<uuid>'), not bare
// uuids, so the invitation actions validate length only.
export const InviteActionSchema = z.object({
  inviteId: z.string().min(1).max(100),
})

export const MemberStatusActionSchema = z.object({
  userId: z.string().min(1).max(100),
  action: z.enum(['suspend', 'reactivate']),
})

export const AuditLogQuerySchema = z.object({
  userId: z.string().min(1).max(100).optional(),
  action: z.string().min(1).max(200).optional(),
  resourceType: z.string().min(1).max(100).optional(),
  resourceId: z.string().min(1).max(200).optional(),
  from: z.string().refine((value) => !Number.isNaN(Date.parse(value)), { message: 'from must be a parseable date' }).optional(),
  to: z.string().refine((value) => !Number.isNaN(Date.parse(value)), { message: 'to must be a parseable date' }).optional(),
})

// ─── Profile ───────────────────────────────────────────────

export const UpdateProfileSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  avatarUrl: z.string().url().max(500).optional().or(z.literal('')),
})

// ─── Integrations ──────────────────────────────────────────

export const ExecuteIntegrationSchema = z.object({
  credentialId: IdSchema,
  operation: z.string().min(1, 'Operation is required'),
  input: z.record(z.string(), z.unknown()).default({}),
})

export const ExecuteCustomConnectorSchema = z.object({
  credentialId: IdSchema.optional(),
  operation: z.string().min(1, 'Operation is required').max(100),
  input: z.record(z.string(), z.unknown()).default({}).refine(value => JSON.stringify(value).length <= 256_000, { message: 'Connector input exceeds 256 KB' }),
})

// ─── OAuth ─────────────────────────────────────────────────

export const OAuthAuthorizeSchema = z.object({
  integration: z.string().min(1, 'Integration key is required'),
  project_id: IdSchema,
})

// ─── Pagination helpers ────────────────────────────────────



export const CustomConnectorOperationSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/),
  name: NameSchema,
  method: z.enum(['GET','POST','PUT','PATCH','DELETE']),
  path: z.string().min(1).max(300).regex(/^\/[A-Za-z0-9_\-.:?=&{}\/]*$/).refine(value => !value.startsWith('//'), 'Operation path must not change the configured origin'),
  inputSchema: z.record(z.string(), z.string()).default({}),
})

export const CreateTeamTemplateSchema = z.object({
  name: NameSchema,
  description: z.string().max(2000).default(''),
  category: z.string().trim().min(1).max(60).default('Team'),
  definition: WorkflowDefinitionSchema.refine(d => d.nodes.length > 0, { message: 'A template needs at least one step' }),
})

export const CreateCustomConnectorSchema = z.object({
  name: NameSchema,
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/),
  description: z.string().max(2000).default(''),
  baseUrl: z.string().url().max(500),
  authType: z.enum(['none','api_key','bearer_token','basic_auth']),
  operations: z.array(CustomConnectorOperationSchema).min(1).max(50),
})

// Schedule policies (Phase 2 scheduling semantics). Defaults live in the
// database columns (0109_schedule_policies.sql) and preserve the pre-existing
// behavior: run_latest = missed occurrences still get their catch-up run,
// allow = scheduled occurrences may overlap a still-running execution.
export const ScheduleMissedRunPolicySchema = z.enum(['run_latest', 'skip_next'])
export const ScheduleOverlapPolicySchema = z.enum(['allow', 'skip_if_running'])

export const CreateScheduleSchema = z.object({
  workflowId: IdSchema,
  cron: z.string().min(5).max(120).refine((value) => value.trim().split(/\s+/).length === 5, 'Cron must contain exactly 5 fields'),
  timezone: z.string().min(1).max(80),
  enabled: z.boolean().default(true),
  missedRunPolicy: ScheduleMissedRunPolicySchema.optional(),
  overlapPolicy: ScheduleOverlapPolicySchema.optional(),
})

export const UpdateScheduleSchema = CreateScheduleSchema.pick({ cron: true, timezone: true, enabled: true, missedRunPolicy: true, overlapPolicy: true })

export const ResolveApprovalSchema = z.object({
  status: z.enum(['approved','rejected','needs_review']),
  responseData: z.record(z.string(), z.unknown()).default({}),
})

export const CreateContactSchema = z.object({
  name: z.string().max(200).default(''),
  email: z.string().email().max(320).optional().or(z.literal('')),
  phone: z.string().max(40).default(''),
  metadata: z.record(z.string(), z.unknown()).default({}),
})

export const CreateConversationSchema = z.object({
  contactId: IdSchema,
  channel: z.enum(['internal','whatsapp','instagram','messenger','sms','email','telegram']),
  projectId: IdSchema.optional(),
  credentialId: IdSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.channel !== 'internal' && (!value.projectId || !value.credentialId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['credentialId'], message: 'projectId and credentialId are required for external channels' })
  }
})

export const CreateConversationMessageSchema = z.object({
  content: z.string().min(1).max(20_000),
})

export const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['asc', 'desc']).default('desc'),
  sortBy: z.string().min(1).max(100).default('created_at'),
  search: z.string().max(200).optional(),
  status: z.string().max(50).optional(),
})

export type PaginationInput = z.infer<typeof PaginationSchema>

// ─── Validation helper ─────────────────────────────────────

/**
 * Parse and validate input. Returns { data } on success or { error, status } on failure.
 * Safe to use in route handlers — returns a Response-ready object.
 */
export function validateInput<S extends z.ZodType>(schema: S, body: unknown):
  | { data: z.output<S> }
  | { error: string; issues: z.ZodIssue[] } {
  const result = schema.safeParse(body)
  if (result.success) {
    return { data: result.data }
  }
  const firstIssue = result.error.issues[0]
  const message = firstIssue
    ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
    : 'Invalid input'
  return { error: message, issues: result.error.issues }
}

// MCP server registry (LaylaFlow as an MCP client)
export const CreateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/, 'Key must be 2 to 80 lowercase letters, digits, hyphens or underscores'),
  description: z.string().max(2000).default(''),
  serverUrl: z.string().min(1).max(500),
  authType: z.enum(['none', 'bearer_token', 'api_key', 'oauth']).default('none'),
  authHeaderName: z.string().max(64).optional(),
  secret: z.string().min(1).max(4096).optional(),
}).strict()

export const UpdateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  serverUrl: z.string().min(1).max(500).optional(),
  authType: z.enum(['none', 'bearer_token', 'api_key', 'oauth']).optional(),
  authHeaderName: z.string().max(64).optional(),
  secret: z.string().min(1).max(4096).optional(),
}).strict()

export const SetMcpToolGrantSchema = z.object({
  toolName: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/, 'Invalid tool name'),
  enabled: z.boolean(),
  readOnly: z.boolean().default(false),
  /** Admin opt-in: an AI agent may queue calls to this data-changing tool for human review. Off unless sent. */
  agentMayPropose: z.boolean().default(false),
}).strict().refine((v) => !(v.readOnly && v.agentMayPropose), { message: 'Read-only tools do not need agent proposals', path: ['agentMayPropose'] })

export const CallMcpToolSchema = z.object({
  toolName: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/, 'Invalid tool name'),
  arguments: z.record(z.string(), z.unknown()).default({}),
}).strict()

export const DecideMcpToolCallRequestSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(500).optional(),
}).strict()
