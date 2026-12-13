import { assertSafeOutboundUrl } from '@/lib/url-safety'
import { mysqlHostProblem, postgresHostProblem, redisHostProblem } from './databases/postgres-target'

/**
 * Validation for the host-like fields connectors take from a credential (shop, site, account,
 * dc, subdomain, store URL) and splice into a request URL. Without it, a value such as
 * "169.254.169.254", "evil.com#", "x@internal" or "a/../b" changes WHICH host receives the
 * request (and the credential headers sent with it).
 *
 * Every function returns '' for an invalid value. Connectors already treat '' as "missing
 * field" and return their normal error, so no operation can build a URL from an unchecked value.
 */

/** One DNS label: lowercase letters, digits and inner hyphens, 1-63 chars. No dots, slashes, '@', ':' or '#'. */
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function stripScheme(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

/** A single subdomain label (BambooHR company, ActiveCampaign account). */
export function vendorSubdomain(raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase()
  return DNS_LABEL.test(value) ? value : ''
}

/**
 * A vendor-owned host: either a bare label ("acme") or "<label><suffix>" (e.g. "acme.atlassian.net").
 * Anything with another suffix, extra labels, a port, a path or userinfo is rejected, so the
 * request can only ever reach a host under the vendor's own domain.
 */
export function vendorHost(raw: unknown, suffix: '.myshopify.com' | '.atlassian.net'): string {
  const value = stripScheme(raw)
  if (!value) return ''
  if (!value.includes('.')) return DNS_LABEL.test(value) ? `${value}${suffix}` : ''
  if (!value.endsWith(suffix)) return ''
  return DNS_LABEL.test(value.slice(0, -suffix.length)) ? value : ''
}

/** Mailchimp data center such as "us21" or "us6". */
export function mailchimpDataCenter(raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase()
  // Same shape the Mailchimp trigger extracts from an API key suffix (-us21).
  return /^[a-z]{2}\d{1,3}$/.test(value) ? value : ''
}

function firstFilled(data: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

/**
 * Creation-time check of the host-like fields of a credential, so a bad value is rejected with
 * a clear message when the credential is saved instead of failing (or being refused) later at
 * run time. Returns an error message, or null when the fields are fine or absent. The connectors
 * validate again at request time; this is the early, user-facing half.
 */
export function validateConnectorHostFields(integrationId: string, data: Record<string, unknown>): string | null {
  switch (integrationId) {
    case 'shopify': {
      const value = firstFilled(data, ['shop'])
      return value !== undefined && !vendorHost(value, '.myshopify.com')
        ? 'shop must be your store name or <store>.myshopify.com' : null
    }
    case 'jira': {
      const value = firstFilled(data, ['site'])
      return value !== undefined && !vendorHost(value, '.atlassian.net')
        ? 'site must be your Jira site name or <site>.atlassian.net' : null
    }
    case 'mailchimp': {
      const value = firstFilled(data, ['dc'])
      return value !== undefined && !mailchimpDataCenter(value)
        ? 'dc must be a Mailchimp data center such as us21' : null
    }
    case 'activecampaign': {
      const value = firstFilled(data, ['account', 'subdomain'])
      return value !== undefined && !vendorSubdomain(value)
        ? 'account must be your ActiveCampaign account name (letters, digits and hyphens only)' : null
    }
    case 'bamboohr': {
      const value = firstFilled(data, ['site', 'subdomain'])
      return value !== undefined && !vendorSubdomain(value)
        ? 'site must be your BambooHR subdomain (letters, digits and hyphens only)' : null
    }
    case 'gitlab': {
      const value = firstFilled(data, ['site', 'url'])
      return value !== undefined && !publicHttpsBaseUrl(value)
        ? 'site must be a public HTTPS GitLab URL (private, local, and credential-bearing URLs are not allowed)' : null
    }
    case 'woocommerce': {
      const value = firstFilled(data, ['shop', 'site'])
      return value !== undefined && !publicHttpsBaseUrl(value)
        ? 'shop must be the public https:// URL of your WooCommerce store' : null
    }
    case 'postgres': {
      const value = firstFilled(data, ['apiKey', 'api_key', 'connectionString'])
      if (value === undefined) return null
      return postgresHostProblem(value)
    }
    case 'redis': {
      const value = firstFilled(data, ['apiKey', 'api_key', 'connectionString'])
      return value === undefined ? null : redisHostProblem(value)
    }
    case 'mysql': {
      const value = firstFilled(data, ['apiKey', 'api_key', 'connectionString'])
      return value === undefined ? null : mysqlHostProblem(value)
    }
    case 'wordpress': case 'odoo': {
      const value = firstFilled(data, ['baseUrl'])
      return value !== undefined && !publicHttpsBaseUrl(value)
        ? 'baseUrl must be a public https:// address (private, local, and credential-bearing URLs are not allowed)' : null
    }
    case 'magento': case 'marketo': case 'insightly': case 'jenkins':
    case 'chargebee': case 'chargify': case 'mastodon': case 'workday':
    case 'nocodb': case 'baserow': case 'deputy': case 'mailchimp_extra':
    case 'freshdesk_extra': case 'woocommerce_extra': case 'capsule_crm': case 'supabase_extra': {
      const value = firstFilled(data, ['baseUrl'])
      return value !== undefined && !publicHttpsBaseUrl(value)
        ? 'baseUrl must be a public https:// URL (private, local, and credential-bearing URLs are not allowed)' : null
    }
    default:
      return null
  }
}

/**
 * Base URL of a customer's self-hosted site (WooCommerce): https only, a public host (no
 * localhost, private/link-local/metadata addresses, embedded credentials), query and fragment
 * dropped, trailing slashes trimmed. A sub-directory install ("https://example.com/shop") is kept.
 * The DNS answer is checked at request time by fetchToPublicHost (http-client.ts).
 */
export function publicHttpsBaseUrl(raw: unknown): string {
  const value = String(raw ?? '').trim()
  if (!value) return ''
  try {
    const url = assertSafeOutboundUrl(value, { allowHttp: false })
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return ''
  }
}
