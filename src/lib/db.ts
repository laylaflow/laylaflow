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
  integrations: 'integrations',
  credentials: 'credentials',
  knowledge_base: 'knowledge_base',
  webhooks: 'webhooks',
  environments: 'environments',
  oauth_states: 'oauth_states',
  custom_connectors: 'custom_connectors',
  workflow_templates: 'workflow_templates',
  workflow_schedules: 'workflow_schedules',
  human_approvals: 'human_approvals',
  contacts: 'contacts',
  conversations: 'conversations',
  conversation_messages: 'conversation_messages',
  api_tokens: 'api_tokens',
} as const

export type TableName = keyof typeof TABLES

const globalForSupabase = globalThis as unknown as {
  supabaseAdmin: SupabaseClient | undefined
  supabase: SupabaseClient | undefined
}

function createSupabaseClients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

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

const { admin, anon } = createSupabaseClients()

export const supabaseAdmin = globalForSupabase.supabaseAdmin ?? admin
export const supabase = globalForSupabase.supabase ?? anon

if (process.env.NODE_ENV !== 'production') {
  globalForSupabase.supabaseAdmin = supabaseAdmin
  globalForSupabase.supabase = supabase
}
