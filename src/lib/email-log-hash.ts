import crypto from 'node:crypto'

/**
 * The GDPR log must show *that* an erasure/export happened for an account without keeping the address it
 * erased. A salt-free SHA-256 of the normalised email still lets support match a person who asks "did you
 * delete my data?" (hash the address they give) but is not readable. Stored in the existing `user_email`
 * column as `sha256:<hex>`; an empty address stays empty.
 */
export function hashEmailForLog(email: unknown): string {
  const normalized = (typeof email === 'string' ? email : '').trim().toLowerCase()
  if (!normalized) return ''
  return `sha256:${crypto.createHash('sha256').update(normalized).digest('hex')}`
}
