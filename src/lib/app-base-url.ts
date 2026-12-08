/** The public address of the app: the configured one, else the origin the request came to. */
export function appBaseUrl(requestUrl: string): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').replace(/\/+$/, '')
  return configured || new URL(requestUrl).origin
}

export function protectedResourceMetadataUrl(base: string): string {
  return `${base}/.well-known/oauth-protected-resource`
}
