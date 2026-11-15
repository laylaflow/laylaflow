/** Browser-safe: the setup dialog uses it, so it must not import server code. */

/** "acme", "acme.zendesk.com" or "https://acme.zendesk.com/agent/..." as the subdomain, or null. */
export function parseSubdomain(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let text = value.trim().toLowerCase()
  const link = /^https:\/\/([^/?#]+)/.exec(text)
  if (link) text = link[1]
  else if (/^[a-z]+:\/\//.test(text)) return null
  if (text.endsWith('.zendesk.com')) text = text.slice(0, -'.zendesk.com'.length)
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(text) ? text : null
}
