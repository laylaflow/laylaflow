import { supabaseAdmin, TABLES } from '@/lib/db'
import { decryptCredentialAsync } from '@/services/credential-vault'

export type ProjectOpenAiCredentialRow = {
  id: string
  encrypted_data: unknown
  integration_id: unknown
  auth_type: unknown
  is_valid: unknown
}

export type ProjectOpenAiCredentialResult =
  | { ok: true; apiKey: string; source: 'project' | 'platform' | 'local' }
  | { ok: false; reason: 'project_not_found' | 'ambiguous' | 'invalid_credential' | 'not_configured' }

export class ProjectOpenAiCredentialUnavailableError extends Error {
  readonly code = 'PROJECT_OPENAI_CREDENTIAL_UNAVAILABLE'
  constructor() {
    super('Project OpenAI credential lookup is unavailable')
    this.name = 'ProjectOpenAiCredentialUnavailableError'
  }
}

export function chooseProjectOpenAiCredential(
  rows: ProjectOpenAiCredentialRow[],
  credentialId?: string,
): { kind: 'selected'; row: ProjectOpenAiCredentialRow } | { kind: 'ambiguous' } | { kind: 'none' } | { kind: 'invalid' } {
  const valid = rows.filter(row => row.integration_id === 'openai' && row.auth_type === 'api_key' && row.is_valid === true && typeof row.encrypted_data === 'string')
  if (credentialId) {
    const row = valid.find(candidate => candidate.id === credentialId)
    return row ? { kind: 'selected', row } : { kind: 'invalid' }
  }
  if (valid.length > 1) return { kind: 'ambiguous' }
  if (valid.length === 0) return { kind: 'none' }
  const only = valid[0]
  return only ? { kind: 'selected', row: only } : { kind: 'none' }
}

/** Resolve only a credential attached to this project; platform fallback is an explicit deployment opt-in. */
export async function resolveProjectOpenAiCredential(input: {
  orgId: string
  projectId: string
  credentialId?: string
}): Promise<ProjectOpenAiCredentialResult> {
  const { data: project, error: projectError } = await supabaseAdmin
    .from(TABLES.projects)
    .select('id')
    .eq('id', input.projectId)
    .eq('org_id', input.orgId)
    .maybeSingle()
  if (projectError) throw new ProjectOpenAiCredentialUnavailableError()
  if (!project) return { ok: false, reason: 'project_not_found' }

  let rows: ProjectOpenAiCredentialRow[]
  if (input.credentialId) {
    const { data, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, encrypted_data, integration_id, auth_type, is_valid')
      .eq('id', input.credentialId)
      .eq('project_id', input.projectId)
      .eq('integration_id', 'openai')
      .eq('auth_type', 'api_key')
      .eq('is_valid', true)
      .maybeSingle()
    if (error) throw new ProjectOpenAiCredentialUnavailableError()
    rows = data ? [data as ProjectOpenAiCredentialRow] : []
  } else {
    const { data, error } = await supabaseAdmin
      .from(TABLES.credentials)
      .select('id, encrypted_data, integration_id, auth_type, is_valid')
      .eq('project_id', input.projectId)
      .eq('integration_id', 'openai')
      .eq('auth_type', 'api_key')
      .eq('is_valid', true)
      .limit(2)
    if (error) throw new ProjectOpenAiCredentialUnavailableError()
    rows = (data || []) as ProjectOpenAiCredentialRow[]
  }

  const selection = chooseProjectOpenAiCredential(rows, input.credentialId)
  if (selection.kind === 'ambiguous') return { ok: false, reason: 'ambiguous' }
  if (selection.kind === 'invalid') return { ok: false, reason: 'invalid_credential' }
  if (selection.kind === 'none') {
    if (process.env.LAYLAFLOW_LOCAL_AI_BASE_URL?.trim()) return { ok: true, apiKey: '', source: 'local' }
    const platformKey = process.env.ALLOW_PLATFORM_ENV_CREDENTIALS === 'true'
      ? String(process.env.OPENAI_API_KEY || '').trim()
      : ''
    if (platformKey && platformKey.length <= 5000) return { ok: true, apiKey: platformKey, source: 'platform' }
    return { ok: false, reason: 'not_configured' }
  }

  let decrypted: Record<string, unknown>
  try {
    decrypted = await decryptCredentialAsync(String(selection.row.encrypted_data))
  } catch {
    return { ok: false, reason: 'invalid_credential' }
  }
  const apiKey = String(decrypted.api_key || decrypted.apiKey || '').trim()
  if (!apiKey || apiKey.length > 5000) return { ok: false, reason: 'invalid_credential' }
  return { ok: true, apiKey, source: 'project' }
}
