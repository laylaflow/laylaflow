import { supabaseAdmin, TABLES } from '@/lib/db'
import { deriveUnlockSigningKey, hashFormPasscode, passcodeProblem, verifyFormUnlock, type StoredPasscode } from '@/lib/form-passcode'

export type PasscodeAdminResult =
  | { ok: true; configured: boolean }
  | { ok: false; status: 400 | 404 | 500; message: string }

/** The active form with this path inside the organization, or null. Other organizations' forms never match. */
async function activeFormWebhookForOrg(path: string, orgId: string): Promise<{ id: string } | null> {
  const { data } = await supabaseAdmin
    .from(TABLES.webhooks)
    .select('id, is_active, projects!inner(org_id)')
    .eq('path', path)
    .eq('is_active', true)
    .eq('projects.org_id', orgId)
    .maybeSingle()
  const row = data as Record<string, unknown> | null
  return row ? { id: String(row.id) } : null
}

/** Whether this organization's form has a passcode. The passcode itself is never returned. */
export async function getFormPasscodeStatusForOrg(orgId: string, path: string): Promise<PasscodeAdminResult> {
  const webhook = await activeFormWebhookForOrg(path, orgId)
  if (!webhook) return { ok: false, status: 404, message: 'Form not found' }
  const { data, error } = await loadFormPasscode(webhook.id)
  if (error) return { ok: false, status: 500, message: 'Could not load the passcode status' }
  return { ok: true, configured: data !== null }
}

/** Set, rotate, or (passcode null) remove this organization's form passcode. */
export async function setFormPasscodeForOrg(orgId: string, path: string, passcode: unknown): Promise<PasscodeAdminResult> {
  if (passcode !== null) {
    const problem = passcodeProblem(passcode)
    if (problem) return { ok: false, status: 400, message: problem }
  }
  const webhook = await activeFormWebhookForOrg(path, orgId)
  if (!webhook) return { ok: false, status: 404, message: 'Form not found' }
  try {
    await setFormPasscode(webhook.id, passcode as string | null)
  } catch {
    return { ok: false, status: 500, message: 'Could not save the passcode' }
  }
  return { ok: true, configured: passcode !== null }
}

/** The stored hash for one form, or null when the form has no passcode. Errors are returned, never hidden. */
export async function loadFormPasscode(webhookId: string): Promise<{ data: StoredPasscode | null; error: Error | null }> {
  const { data, error } = await supabaseAdmin
    .from('form_passcodes')
    .select('salt, hash')
    .eq('webhook_id', webhookId)
    .maybeSingle()
  if (error) return { data: null, error: error as Error }
  if (!data) return { data: null, error: null }
  return { data: { salt: String(data.salt), hash: String(data.hash) }, error: null }
}

/** Set a new passcode, or remove it when passcode is null. Rotating replaces the salt and hash, which ends old unlocks. */
export async function setFormPasscode(webhookId: string, passcode: string | null): Promise<void> {
  if (passcode === null) {
    const { error } = await supabaseAdmin.from('form_passcodes').delete().eq('webhook_id', webhookId)
    if (error) throw error
    return
  }
  const stored = hashFormPasscode(passcode)
  const { error } = await supabaseAdmin
    .from('form_passcodes')
    .upsert({ webhook_id: webhookId, salt: stored.salt, hash: stored.hash, updated_at: new Date().toISOString() }, { onConflict: 'webhook_id' })
  if (error) throw error
}

/** True when the request carries a valid unlock for this form's current passcode. Any failure to check counts as locked. */
export function isFormUnlocked(webhookId: string, stored: StoredPasscode, token: string | undefined): boolean {
  try {
    const key = deriveUnlockSigningKey(process.env.CREDENTIAL_ENCRYPTION_KEY || '')
    return verifyFormUnlock(key, token, webhookId, stored, Date.now())
  } catch {
    return false
  }
}
