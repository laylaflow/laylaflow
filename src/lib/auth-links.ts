/** True when the token's sign-in method is a one-time link or code (reset and magic links), not a password or OAuth login. */
export function tokenCameFromOneTimeLink(token: string): boolean {
  try {
    const part = token.split('.')[1]
    if (!part) return false
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { amr?: Array<{ method?: string }> | string[] }
    const methods = (claims.amr ?? []).map(entry => typeof entry === 'string' ? entry : entry?.method)
    return methods.some(m => m === 'recovery' || m === 'otp')
  } catch {
    return false
  }
}
