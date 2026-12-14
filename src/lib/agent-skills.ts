import { supabaseAdmin, TABLES } from '@/lib/db'

import { AGENT_SKILL_DESCRIPTION_MAX_CHARS, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS, AGENT_SKILL_MAX_PER_AGENT, AGENT_SKILL_NAME_MAX_CHARS, readAgentSkillIds } from './agent-skill-utils'

import type { AgentSkill } from './agent-skill-utils'

/** Only accept bounded UUID references from saved AI Agent node data. */
export function readAgentSkillIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim().toLowerCase()
    if (!UUID.test(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= AGENT_SKILL_MAX_PER_AGENT) break
  }
  return ids
}

/** Load only skills belonging to the executing organization; foreign or deleted IDs never resolve. */
export async function loadAgentSkills(orgId: string | undefined, value: unknown): Promise<AgentSkill[]> {
  const ids = readAgentSkillIds(value)
  if (ids.length === 0) return []
  if (!orgId) throw new Error('Agent skills require organization context')
  const { data, error } = await supabaseAdmin.from(TABLES.agent_skills)
    .select('id,name,description,instructions,version')
    .eq('org_id', orgId)
    .in('id', ids)
    .order('name', { ascending: true })
  if (error) throw new Error('Agent skills are temporarily unavailable')
  const allowed = new Set(ids)
  return ((data ?? []) as Array<Record<string, unknown>>)
    .filter(row => allowed.has(String(row.id).toLowerCase()))
    .map(row => ({
      id: String(row.id),
      name: String(row.name).slice(0, AGENT_SKILL_NAME_MAX_CHARS),
      description: String(row.description || '').slice(0, AGENT_SKILL_DESCRIPTION_MAX_CHARS),
      instructions: String(row.instructions).slice(0, AGENT_SKILL_INSTRUCTIONS_MAX_CHARS),
      version: Math.max(1, Number(row.version) || 1),
    }))
}

