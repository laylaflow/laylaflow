/** Browser-safe: the setup dialog uses it, so it must not import server code. */

/** "acme", "acme.<suffix>" or "https://acme.<suffix>/..." as the subdomain, or null. Suffix is e.g. "zendesk.com". */
export function parseHelpdeskSubdomain(value: unknown, suffix: string): string | null {
  if (typeof value !== 'string') return null
  let text = value.trim().toLowerCase()
  const link = /^https:\/\/([^/?#]+)/.exec(text)
  if (link) text = link[1]
  else if (/^[a-z]+:\/\//.test(text)) return null
  if (text.endsWith(`.${suffix}`)) text = text.slice(0, -(suffix.length + 1))
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(text) ? text : null
}

/** "acme", "acme.zendesk.com" or "https://acme.zendesk.com/agent/..." as the subdomain, or null. */
export function parseSubdomain(value: unknown): string | null {
  return parseHelpdeskSubdomain(value, 'zendesk.com')
}

/** "acme", "acme.freshdesk.com" or "https://acme.freshdesk.com/..." as the subdomain, or null. */
export function parseFreshdeskDomain(value: unknown): string | null {
  return parseHelpdeskSubdomain(value, 'freshdesk.com')
}
