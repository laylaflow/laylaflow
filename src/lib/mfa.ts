/**
 * Two-factor sign-in (authenticator app).
 *
 * Supabase Auth owns the factor itself. A password sign-in gives a token at assurance level "aal1"; proving
 * a code from the authenticator app gives a token at "aal2". LaylaFlow's rule is simple: if a person has a
 * verified factor, their API calls need an aal2 token. Everything here is server-side.
 */
import { createHash, randomBytes } from 'node:crypto'
import { constantTimeEquals } from '@/lib/crypto'
import { supabaseAdmin } from '@/lib/db'

export class MfaRequiredError extends Error {
  /** MFA_REQUIRED: the person has factors and must complete the second step. MFA_ENROLLMENT_REQUIRED: an organization requires two-factor and this person has none yet. */
  code: 'MFA_REQUIRED' | 'MFA_ENROLLMENT_REQUIRED'
  constructor(code: 'MFA_REQUIRED' | 'MFA_ENROLLMENT_REQUIRED' = 'MFA_REQUIRED') {
    super('Two-factor sign-in required')
    this.code = code
  }
}

/** The assurance level claimed by an access token that has already been verified elsewhere. */
export function tokenAal(token: string): 'aal1' | 'aal2' | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const aal = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { aal?: unknown }).aal
    return aal === 'aal2' ? 'aal2' : aal === 'aal1' ? 'aal1' : null
  } catch {
    return null
  }
}

// ─── Which people have a verified factor ────────────────

// The cache is per process. A stale "no factors" answer is the unsafe direction (a session that has not
// stepped up would pass for as long as it lives, on a replica that has not seen the enrolment), so it is
// kept very short; a stale "has factors" answer only forces a step-up and can live longer.
const CACHE_MS = 30_000
const NEGATIVE_CACHE_MS = 3_000
const cache = new Map<string, { at: number; factorIds: string[] }>()

export function invalidateMfaCache(userId?: string) {
  if (userId) cache.delete(userId)
  else cache.clear()
}

interface AdminFactor { id: string; status?: string; factor_type?: string }

/** Ids of the person's verified authenticator-app factors. Throws if Supabase cannot answer, so callers fail closed. */
export async function verifiedFactorIds(userId: string, opts: { fresh?: boolean } = {}): Promise<string[]> {
  const hit = opts.fresh ? undefined : cache.get(userId)
  if (hit && Date.now() - hit.at < (hit.factorIds.length > 0 ? CACHE_MS : NEGATIVE_CACHE_MS)) return hit.factorIds
  const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId })
  if (error) throw error
  const factorIds = ((data?.factors ?? []) as AdminFactor[])
    .filter(f => f.status === 'verified' && (f.factor_type === undefined || f.factor_type === 'totp'))
    .map(f => f.id)
  cache.set(userId, { at: Date.now(), factorIds })
  return factorIds
}

/** True when this person must complete the second step but the token only proves the first. */
export async function mustStepUp(userId: string, token: string): Promise<boolean> {
  const aal = tokenAal(token)
  // Supabase signs an assurance level into every token it issues. A verified token without one did not come
  // from a Supabase Auth version that supports two-factor, so there is no second step to require.
  if (aal !== 'aal1') return false
  return (await verifiedFactorIds(userId)).length > 0
}

/**
 * The organization-level counterpart: when the organization requires two-factor, a member with no
 * verified factor and only a password-level token is blocked until they enroll. A person who has
 * enrolled is already covered by mustStepUp, and an aal2 token always passes. Errors from the factor
 * lookup propagate so callers fail closed, exactly like mustStepUp.
 */
export async function mustEnrollForOrg(requireMfa: boolean, userId: string, token: string): Promise<boolean> {
  if (!requireMfa) return false
  if (tokenAal(token) === 'aal2') return false
  return (await verifiedFactorIds(userId)).length === 0
}

// ─── Supabase Auth calls made with the person's own token ──

function goTrue(path: string): string {
  return `${String(process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/$/, '')}/auth/v1${path}`
}

async function goTrueRequest<T>(method: string, path: string, token: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  const res = await fetch(goTrue(path), {
    method,
    headers: { 'Content-Type': 'application/json', apikey: String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY), Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(5_000),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) return { ok: false, status: res.status, message: String(json.msg || json.message || json.error_description || 'Request failed') }
  return { ok: true, data: json as T }
}

export interface EnrollResult { id: string; secret: string; uri: string; qrCode: string }

export async function enrollTotp(token: string, friendlyName: string): Promise<EnrollResult | { error: string }> {
  const r = await goTrueRequest<{ id: string; totp?: { qr_code?: string; secret?: string; uri?: string } }>('POST', '/factors', token, { factor_type: 'totp', friendly_name: friendlyName, issuer: 'LaylaFlow' })
  if (!r.ok || !r.data.totp) return { error: r.ok ? 'Could not start setup' : r.message }
  return { id: r.data.id, secret: r.data.totp.secret ?? '', uri: r.data.totp.uri ?? '', qrCode: `data:image/svg+xml;utf-8,${encodeURIComponent(r.data.totp.qr_code ?? '')}` }
}

export interface VerifiedSession { access_token: string; refresh_token: string; expires_in?: number; expires_at?: number; token_type?: string }

/** Challenge and verify a code. On success Supabase returns a session promoted to aal2. */
export async function verifyTotp(token: string, factorId: string, code: string): Promise<{ ok: true; session: VerifiedSession } | { ok: false; status: number; message: string }> {
  const challenge = await goTrueRequest<{ id: string }>('POST', `/factors/${encodeURIComponent(factorId)}/challenge`, token, {})
  if (!challenge.ok) return challenge
  const verified = await goTrueRequest<VerifiedSession>('POST', `/factors/${encodeURIComponent(factorId)}/verify`, token, { challenge_id: challenge.data.id, code })
  if (!verified.ok) return verified
  return { ok: true, session: verified.data }
}

/** Remove every factor a person has, verified or not. */
export async function removeAllFactors(userId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId })
  if (error) throw error
  for (const factor of (data?.factors ?? []) as AdminFactor[]) {
    const { error: deleteError } = await supabaseAdmin.auth.admin.mfa.deleteFactor({ userId, id: factor.id })
    if (deleteError) throw deleteError
  }
  invalidateMfaCache(userId)
}

/** Remove factors that were started but never confirmed, so abandoned setups do not pile up. */
export async function removeUnverifiedFactors(userId: string): Promise<void> {
  const { data } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId })
  for (const factor of (data?.factors ?? []) as AdminFactor[]) {
    if (factor.status !== 'verified') await supabaseAdmin.auth.admin.mfa.deleteFactor({ userId, id: factor.id })
  }
}

// ─── Recovery codes ─────────────────────────────────────

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // no look-alike characters
export const RECOVERY_CODE_COUNT = 10

/** Ten codes like "k3x9m-p2q7w-v8d4n": 15 characters from 31, about 74 bits each. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(15)
    const chars = Array.from(bytes, b => ALPHABET[b % ALPHABET.length]).join('')
    return `${chars.slice(0, 5)}-${chars.slice(5, 10)}-${chars.slice(10, 15)}`
  })
}

export function normalizeRecoveryCode(input: string): string {
  return input.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex')
}

export function sameHash(a: string, b: string): boolean {
  return constantTimeEquals(a, b)
}

/** Replace a person's recovery codes with a fresh set and return the plain codes (shown once). */
export async function replaceRecoveryCodes(userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes()
  const { error: clearError } = await supabaseAdmin.from('mfa_recovery_codes').delete().eq('user_id', userId)
  if (clearError) throw clearError
  const { error } = await supabaseAdmin.from('mfa_recovery_codes').insert(codes.map(code => ({ user_id: userId, code_hash: hashRecoveryCode(code) })))
  if (error) throw error
  return codes
}

/** Use up one recovery code. True only if it matched an unused code, and it cannot be used twice. */
export async function consumeRecoveryCode(userId: string, input: string): Promise<boolean> {
  const hash = hashRecoveryCode(input)
  if (normalizeRecoveryCode(input).length !== 15) return false
  const { data, error } = await supabaseAdmin
    .from('mfa_recovery_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('code_hash', hash)
    .is('used_at', null)
    .select('id')
  if (error) throw error
  return (data?.length ?? 0) > 0
}

export async function recoveryCodesRemaining(userId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.from('mfa_recovery_codes').select('id').eq('user_id', userId).is('used_at', null)
  if (error) throw error
  return data?.length ?? 0
}

export async function clearRecoveryCodes(userId: string): Promise<void> {
  const { error } = await supabaseAdmin.from('mfa_recovery_codes').delete().eq('user_id', userId)
  if (error) throw error
}
