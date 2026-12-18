import { supabaseAdmin } from '@/lib/db'
import { deriveUnlockSigningKey, hashFormPasscode, verifyFormUnlock, type StoredPasscode } from '@/lib/form-passcode'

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
