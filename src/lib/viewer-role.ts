// View-only members can read but never change anything. createHandlers applies this one rule to every
// route, so a new write route is safe by default instead of needing its own role check.

const OWN_ACCOUNT_PREFIXES = ['/api/v1/profile', '/api/v1/auth', '/api/auth']

/** True when a view-only member is trying a change (anything but GET/HEAD/OPTIONS) outside their own account. */
export function viewerWriteBlocked(role: string, method: string, pathname: string): boolean {
  if (role !== 'viewer') return false
  const m = method.toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false
  return !OWN_ACCOUNT_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}
