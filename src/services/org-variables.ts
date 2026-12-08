import { supabaseAdmin, TABLES } from '@/lib/db'
import { VARIABLE_MAX_COUNT, resolveVariables, type RunEnvironment, type VariableEnvironment, type VariableType } from '@/lib/org-variables'

export interface OrgVariable { id: string; key: string; value: string; description: string; updated_at: string; environment: VariableEnvironment; type: VariableType }

export async function listOrgVariables(orgId: string): Promise<OrgVariable[]> {
  const { data, error } = await supabaseAdmin
    .from(TABLES.org_variables).select('id, key, value, description, updated_at, environment, type').eq('org_id', orgId).order('key').limit(VARIABLE_MAX_COUNT * 3)
  if (error) throw error
  return (data ?? []) as OrgVariable[]
}

/** Name to value for the environment a run uses, for {{vars.NAME}} in a running workflow. */
export async function loadOrgVariables(orgId: string, environment: RunEnvironment = 'production'): Promise<Record<string, unknown>> {
  return resolveVariables(await listOrgVariables(orgId), environment)
}

export async function upsertOrgVariable(orgId: string, userId: string | null, input: { key: string; value: string; description: string; environment?: VariableEnvironment; type?: VariableType }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const environment = input.environment ?? 'all'
  const { data: existing, error: lookupError } = await supabaseAdmin.from(TABLES.org_variables).select('id').eq('org_id', orgId).eq('key', input.key).eq('environment', environment).maybeSingle()
  if (lookupError) throw lookupError
  if (!existing) {
    // The limit counts names, not per-environment values, so a name may carry a value for every environment.
    const { data: names, error: countError } = await supabaseAdmin.from(TABLES.org_variables).select('key').eq('org_id', orgId).limit(VARIABLE_MAX_COUNT * 3)
    if (countError) throw countError
    const distinct = new Set((names ?? []).map((row: { key: string }) => row.key))
    if (!distinct.has(input.key) && distinct.size >= VARIABLE_MAX_COUNT) return { ok: false, reason: `An organization can have at most ${VARIABLE_MAX_COUNT} variables` }
  }
  const { error } = await supabaseAdmin.from(TABLES.org_variables).upsert(
    { org_id: orgId, key: input.key, environment, type: input.type ?? 'text', value: input.value, description: input.description, updated_by: userId, updated_at: new Date().toISOString() },
    { onConflict: 'org_id,key,environment' },
  )
  if (error) throw error
  return { ok: true }
}

/** Remove one environment's value; with no environment, remove the name and every value it has. */
export async function deleteOrgVariable(orgId: string, key: string, environment?: VariableEnvironment): Promise<void> {
  let query = supabaseAdmin.from(TABLES.org_variables).delete().eq('org_id', orgId).eq('key', key)
  if (environment) query = query.eq('environment', environment)
  const { error } = await query
  if (error) throw error
}
