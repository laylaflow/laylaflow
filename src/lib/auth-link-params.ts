/**
 * Supabase puts the result of an emailed link in the address fragment (#access_token=...&refresh_token=...)
 * or, when something went wrong, in an error (#error=access_denied&error_code=otp_expired). Fragments never
 * reach the server, so only the browser can read them.
 */
export interface AuthLinkParams {
  accessToken: string | null
  refreshToken: string | null
  type: string | null
  errorCode: string | null
  errorDescription: string | null
}

export function parseAuthLinkHash(hash: string): AuthLinkParams {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  return {
    accessToken: params.get('access_token'),
    refreshToken: params.get('refresh_token'),
    type: params.get('type'),
    errorCode: params.get('error_code') || params.get('error'),
    errorDescription: params.get('error_description'),
  }
}

/** A plain sentence for each failure, never the raw provider text. */
export function describeAuthLinkError(errorCode: string | null): string {
  if (errorCode === 'otp_expired' || errorCode === 'access_denied') return 'This link has expired or was already used. Please request a new one.'
  return 'This link could not be used. Please request a new one.'
}
