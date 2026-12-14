export const AGENT_SKILL_MAX_PER_AGENT = 5
export const AGENT_SKILL_NAME_MAX_CHARS = 100
export const AGENT_SKILL_DESCRIPTION_MAX_CHARS = 500
export const AGENT_SKILL_INSTRUCTIONS_MAX_CHARS = 6000
export const AGENT_SKILL_PROMPT_OVERHEAD_CHARS = 420

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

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
