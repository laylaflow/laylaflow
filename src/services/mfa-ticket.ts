/**
 * The proof that someone has passed the password step but not yet the authenticator code.
 *
 * A password-only session must never reach the browser: the API would accept it for anything that does not
 * check the assurance level, and a stolen password would be enough. So the server keeps the session inside an
 * encrypted, short-lived ticket. The browser only holds the ticket and sends it back with the code.
 */
import { decryptCredentialAsync, encryptCredential } from './credential-vault'

const CONTEXT = 'mfa-ticket'
export const MFA_TICKET_TTL_MS = 5 * 60 * 1000

export interface MfaTicketContents {
  userId: string
  factorId: string
  session: { access_token: string; refresh_token: string; expires_at?: number | null; expires_in?: number | null; token_type?: string | null }
}

export function issueMfaTicket(contents: MfaTicketContents, now = Date.now()): string {
  return encryptCredential({ ...contents, exp: now + MFA_TICKET_TTL_MS }, CONTEXT)
}

/** Returns the contents, or null if the ticket is forged, for another purpose, malformed or expired. */
export async function openMfaTicket(ticket: unknown, now = Date.now()): Promise<MfaTicketContents | null> {
  if (typeof ticket !== 'string' || !ticket || ticket.length > 8192) return null
  try {
    const data = await decryptCredentialAsync(ticket, CONTEXT) as Partial<MfaTicketContents> & { exp?: number }
    if (typeof data.exp !== 'number' || data.exp < now) return null
    if (!data.userId || !data.factorId || !data.session?.access_token || !data.session.refresh_token) return null
    return { userId: data.userId, factorId: data.factorId, session: data.session }
  } catch {
    return null
  }
}
