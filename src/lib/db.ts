import { createClient, SupabaseClient } from '@supabase/supabase-js'

export const TABLES = {
  profiles: 'profiles',
  organizations: 'organizations',
  organization_members: 'organization_members',
  projects: 'projects',
  workflows: 'workflows',
  workflow_versions: 'workflow_versions',
  executions: 'executions',
  node_executions: 'node_executions',
  social_post_locks: 'social_post_locks',
  integrations: 'integrations',
  credentials: 'credentials',
  external_secret_stores: 'external_secret_stores',
  knowledge_base: 'knowledge_base',
  webhooks: 'webhooks',
  webhook_capture_snapshots: 'webhook_capture_snapshots',
  event_subscriptions: 'event_subscriptions',
  event_deliveries: 'event_deliveries',
  business_systems: 'business_systems',
  business_system_components: 'business_system_components',
  environments: 'environments',
  oauth_states: 'oauth_states',
  custom_connectors: 'custom_connectors',
  sdk_node_packages: 'sdk_node_packages',
  mcp_servers: 'mcp_servers',
  mcp_server_tool_grants: 'mcp_server_tool_grants',
  mcp_tool_call_requests: 'mcp_tool_call_requests',
  mcp_run_requests: 'mcp_run_requests',
  app_requests: 'app_requests',
  mcp_oauth_connections: 'mcp_oauth_connections',
  mcp_oauth_sessions: 'mcp_oauth_sessions',
  review_notification_state: 'review_notification_state',
  laypilot_brief_email: 'laypilot_brief_email',
  data_stores: 'data_stores',
  data_store_rows: 'data_store_rows',
  data_structures: 'data_structures',
  org_variables: 'org_variables',
  git_sync_connections: 'git_sync_connections',
  git_sync_runs: 'git_sync_runs',
  ai_model_policies: 'ai_model_policies',
  ai_model_tiers: 'ai_model_tiers',
  agent_memories: 'agent_memories',
  laypilot_conversations: 'laypilot_conversations',
  laypilot_messages: 'laypilot_messages',
  agent_skills: 'agent_skills',
  agent_runs: 'agent_runs',
  agent_tool_actions: 'agent_tool_actions',
  agent_action_proposals: 'agent_action_proposals',
  ai_agent_settings: 'ai_agent_settings',
  agent_delegation_runs: 'agent_delegation_runs',
  agent_board_tasks: 'agent_board_tasks',
  workflow_templates: 'workflow_templates',
  workflow_snippets: 'workflow_snippets',
  workflow_schedules: 'workflow_schedules',
  workflow_event_triggers: 'workflow_event_triggers',
  workflow_governance_policies: 'workflow_governance_policies',
  org_managed_connections: 'org_managed_connections',
  ai_decision_proposals: 'ai_decision_proposals',
  human_approvals: 'human_approvals',
  execution_ai_incidents: 'execution_ai_incidents',
  execution_ai_incident_events: 'execution_ai_incident_events',
  contacts: 'contacts',
  conversations: 'conversations',
  conversation_messages: 'conversation_messages',
  api_tokens: 'api_tokens',
  scim_tokens: 'scim_tokens',
  organization_billing_profiles: 'organization_billing_profiles',
  billing_payments: 'billing_payments',
  billing_credit_notes: 'billing_credit_notes',
  billing_payment_refs: 'billing_payment_refs',
  virtual_office_departments: 'virtual_office_departments',
  virtual_office_rooms: 'virtual_office_rooms',
  virtual_office_desks: 'virtual_office_desks',
  virtual_office_agents: 'virtual_office_agents',
  virtual_office_runs: 'virtual_office_runs',
  virtual_office_desk_events: 'virtual_office_desk_events',
  virtual_office_knowledge_stations: 'virtual_office_knowledge_stations',
  virtual_office_state: 'virtual_office_state',
  office_workflow_nodes: 'office_workflow_nodes',
  office_schedule_state: 'office_schedule_state',
  office_event_trigger_state: 'office_event_trigger_state',
  webhook_responses: 'webhook_responses',
  workflow_files: 'workflow_files',
  office_node_connections: 'office_node_connections',
  office_run_steps: 'office_run_steps',
  office_intake_events: 'office_intake_events',
  office_blueprint_conversations: 'office_blueprint_conversations',
  workflow_iterator_runs: 'workflow_iterator_runs',
  workflow_iterator_items: 'workflow_iterator_items',
  builder_waitlist: 'builder_waitlist',
  investor_pipeline: 'investor_pipeline',
  workflow_marketplace_listings: 'workflow_marketplace_listings',
  marketplace_listing_versions: 'marketplace_listing_versions',
  marketplace_purchases: 'marketplace_purchases',
  creator_payout_accounts: 'creator_payout_accounts',
  creator_earnings_ledger: 'creator_earnings_ledger',
  creator_payouts: 'creator_payouts',
} as const

export type TableName = keyof typeof TABLES

const globalForSupabase = globalThis as unknown as {
  supabaseAdmin: SupabaseClient | undefined
  supabase: SupabaseClient | undefined
}

function createUnavailableBuildClient(): SupabaseClient {
  // Next.js evaluates route modules during production builds to collect route
  // metadata. Do not fabricate credentials or connect to a database at build
  // time; fail if any code actually tries to use this client.
  return new Proxy({} as SupabaseClient, {
    get() {
      throw new Error('Supabase client was accessed during build without runtime credentials')
    },
  })
}

function createSupabaseClients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  // Route modules are imported by Next.js during the production build, when
  // runtime secrets are intentionally unavailable in CI. Defer client creation
  // only for that phase; production server startup still fails closed.
  if (process.env.NEXT_PHASE === 'phase-production-build' && (!url || !anonKey || !serviceKey)) {
    const unavailable = createUnavailableBuildClient()
    return { admin: unavailable, anon: unavailable }
  }

  // Fail fast — no silent fallback to placeholder credentials.
  // validateEnv() (called from instrumentation.ts) catches this at startup,
  // but this guard also protects direct imports of this module.
  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL is not set')
  if (!anonKey) throw new Error('NEXT_PUBLIC_SUPABASE_ANON_KEY is not set')
  if (!serviceKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false },
  })

  const anon = createClient(url, anonKey, {
    auth: { persistSession: false },
  })

  return { admin, anon }
}

type AuthClientFactory = () => SupabaseClient

const newAuthClient: AuthClientFactory = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
})

let authClientFactory = newAuthClient

/**
 * A throwaway anon client for calls that create or rotate a session (sign-in, sign-up, refresh).
 * auth-js keeps the session and the in-flight refresh on the client instance, and a second refresh that
 * arrives while one is running is handed the FIRST caller's session. Never run these on a shared client.
 */
export function createAuthClient(): SupabaseClient {
  return authClientFactory()
}

/** Test seam: route sign-in calls to a stubbed client. Pass null to restore the real factory. */
export function setAuthClientFactoryForTest(factory: AuthClientFactory | null): void {
  authClientFactory = factory ?? newAuthClient
}

const { admin, anon } = createSupabaseClients()

export const supabaseAdmin = globalForSupabase.supabaseAdmin ?? admin
export const supabase = globalForSupabase.supabase ?? anon

if (process.env.NODE_ENV !== 'production') {
  globalForSupabase.supabaseAdmin = supabaseAdmin
  globalForSupabase.supabase = supabase
}
