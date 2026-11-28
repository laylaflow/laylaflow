/**
 * Starter Office Packs — 1-click onboarding for the Virtual Office.
 *
 * Three pre-built packs from the blueprint:
 *   A. Solo Founder (3 agents: Inbox Triage, Lead Researcher, Content)
 *   B. Client Agency (3 agents: Onboarding, Reports, Scope Guard)
 *   C. E-Commerce & Support (2 agents: Support, Ops Watchdog)
 *
 * Each pack pre-provisions office_agent_roles with the permission
 * matrix, system prompt template, and tool permissions configured
 * for the role. The user picks a pack during onboarding and the
 * roles appear immediately on the virtual office.
 */

import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { createOfficeAgentRole, type CreateOfficeAgentRoleInput } from './office-agent-roles'

export interface OfficePack {
  key: string
  name: string
  description: string
  roles: CreateOfficeAgentRoleInput[]
}

export const OFFICE_PACKS: OfficePack[] = [
  {
    key: 'solo-founder',
    name: 'Solo Founder Office',
    description: 'Maya triages your inbox, Leo researches leads, Sam repurposes content — all asking before sending.',
    roles: [
      {
        name: 'Maya',
        roleType: 'triage',
        avatar: '👩‍💻',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'gmail.read': 'autonomous',
          'gmail.draft': 'autonomous',
          'gmail.send': 'require_approval',
          'gmail.label': 'autonomous',
        },
        status: 'active',
      usePreferredModel: false,
      },
      {
        name: 'Leo',
        roleType: 'researcher',
        avatar: '🕵️',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'http_request.get': 'autonomous',
          'slack.post': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
      {
        name: 'Sam',
        roleType: 'content',
        avatar: '✍️',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'notion.read': 'autonomous',
          'notion.create': 'autonomous',
          'twitter.post': 'require_approval',
          'linkedin.post': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
    ],
  },
  {
    key: 'client-agency',
    name: 'Client Agency Office',
    description: 'Elena onboards clients, Marcus builds weekly reports, Nora guards against scope creep.',
    roles: [
      {
        name: 'Elena',
        roleType: 'onboarding',
        avatar: '📋',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'slack.create_channel': 'autonomous',
          'notion.create': 'autonomous',
          'gmail.send': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
      {
        name: 'Marcus',
        roleType: 'reports',
        avatar: '📊',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'google_sheets.read': 'autonomous',
          'github.read': 'autonomous',
          'gmail.send': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
      {
        name: 'Nora',
        roleType: 'scope_guard',
        avatar: '🛡️',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'slack.read': 'autonomous',
          'gmail.read': 'autonomous',
          'gmail.draft': 'autonomous',
          'gmail.send': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
    ],
  },
  {
    key: 'ecommerce-support',
    name: 'E-Commerce & Support Office',
    description: 'Chloe handles Tier-1 support, Liam watches inventory and alerts on anomalies.',
    roles: [
      {
        name: 'Chloe',
        roleType: 'support',
        avatar: '🎧',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'knowledge_base.search': 'autonomous',
          'gmail.draft': 'autonomous',
          'gmail.send': 'require_approval',
          'stripe.refund': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
      {
        name: 'Liam',
        roleType: 'ops',
        avatar: '📦',
        systemPromptTemplate: '',
        knowledgeBaseIds: [],
        toolPermissions: {
          'shopify.read': 'autonomous',
          'http_request.get': 'autonomous',
          'gmail.send': 'require_approval',
        },
        status: 'active',
      usePreferredModel: false,
      },
    ],
  },
]

/**
 * Install a starter office pack — creates all the roles for the pack
 * in the caller's org. Idempotent: if a role with the same name
 * already exists, it is skipped (not overwritten).
 */
export async function installOfficePack(params: {
  orgId: string
  userId: string
  packKey: string
}): Promise<{ installed: string[]; skipped: string[]; failed: string[]; error?: string }> {
  const pack = OFFICE_PACKS.find(p => p.key === params.packKey)
  if (!pack) return { installed: [], skipped: [], failed: [], error: `Unknown pack: ${params.packKey}` }
  // Names already in the org are skipped on purpose; any other creation failure
  // (database error, validation) must be reported, not folded into "skipped".
  const { data: existingRows, error: existingError } = await supabaseAdmin
    .from(TABLES.office_agent_roles)
    .select('name')
    .eq('org_id', params.orgId)
  if (existingError) {
    logger.error({ error: existingError, orgId: params.orgId, packKey: params.packKey }, 'Failed to read existing office roles for pack install')
    return { installed: [], skipped: [], failed: [], error: 'Failed to read existing roles' }
  }
  const existing = new Set((existingRows || []).map(row => String((row as Record<string, unknown>).name || '').toLowerCase()))
  const installed: string[] = []
  const skipped: string[] = []
  const failed: string[] = []
  for (const roleInput of pack.roles) {
    if (existing.has(roleInput.name.toLowerCase())) { skipped.push(roleInput.name); continue }
    const role = await createOfficeAgentRole({ orgId: params.orgId, userId: params.userId, input: roleInput })
    if (role) installed.push(role.name)
    else failed.push(roleInput.name)
  }
  return { installed, skipped, failed }
}

/**
 * List all available office packs. Pure function — no database access.
 */
export function listOfficePacks(): OfficePack[] {
  return OFFICE_PACKS.map(pack => ({ ...pack, roles: pack.roles.map(r => ({ ...r, systemPromptTemplate: r.systemPromptTemplate || '' })) }))
}
