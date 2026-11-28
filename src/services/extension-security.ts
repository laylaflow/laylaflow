/**
 * Extension security — package manifest validation for marketplace
 * connectors.
 *
 * Validates connector manifests submitted to the marketplace to
 * prevent: SSRF (blocking internal URLs — including hex/octal/decimal
 * IP encodings, which the URL parser normalizes and url-safety
 * rejects), secret exfiltration (checking for suspicious field names),
 * and structural problems (empty operations, bad keys, unsupported
 * auth types).
 *
 * Wiring (previously this validator had zero production callers):
 *  - POST /api/v1/marketplace/submit validates the connector's manifest
 *    before the submission is persisted.
 *  - POST /api/v1/custom-connectors validates the manifest before insert.
 *
 * URL checks use the string-level `assertSafeOutboundUrl` from
 * '@/lib/url-safety' — the same library the runtime safeFetch path uses.
 * DNS is deliberately NOT resolved here (that would require
 * assertSafeOutboundUrlResolved, an async check; the marketplace string
 * contract stays synchronous and DNS-name → private-IP abuse is caught at
 * request time by safeFetch). Plain http:// is a WARNING, not an error —
 * matching the long-standing marketplace policy of nudging publishers to
 * TLS without breaking legitimate non-TLS endpoints.
 */

import { assertSafeOutboundUrl, UnsafeUrlError } from '@/lib/url-safety'

/** A validated connector manifest entry. */
export interface ConnectorManifestValidation {
  valid: boolean
  errors: string[]
  warnings: string[]
}

/** Field names that look like they exfiltrate secrets. */
const SUSPICIOUS_FIELD_NAMES = [
  /api[_-]?key/i,
  /secret/i,
  /password/i,
  /token/i,
  /credential/i,
  /private[_-]?key/i,
  /access[_-]?key/i,
]

/** Absolute-URL-looking string values (used to sweep operation fields). */
const ABSOLUTE_URL_PATTERN = /^https?:\/\//i

/**
 * Collect absolute-URL string values embedded in operation objects (one
 * level deep, including declared `fields` entries) so every endpoint-like
 * field in the manifest goes through the same safety check as baseUrl.
 */
function collectOperationUrls(operations: unknown[]): Array<{ label: string; url: string }> {
  const found: Array<{ label: string; url: string }> = []
  if (!Array.isArray(operations)) return found

  const scanRecord = (record: Record<string, unknown>, labelPrefix: string) => {
    for (const [field, value] of Object.entries(record)) {
      if (typeof value === 'string' && ABSOLUTE_URL_PATTERN.test(value)) {
        found.push({ label: `${labelPrefix} field "${field}"`, url: value })
      }
    }
  }

  for (const op of operations) {
    if (!op || typeof op !== 'object') continue
    const record = op as Record<string, unknown>
    const label = `Operation "${String(record.name ?? record.key ?? 'unnamed')}"`
    scanRecord(record, label)
    if (Array.isArray(record.fields)) {
      for (const field of record.fields) {
        if (field && typeof field === 'object') {
          scanRecord(field as Record<string, unknown>, `${label} declared field`)
        }
      }
    }
  }
  return found
}

/**
 * Run one manifest URL field through the string-level outbound-URL safety
 * check. Unsafe URLs become hard errors; plain http:// becomes a warning.
 */
function checkManifestUrl(label: string, rawUrl: string, errors: string[], warnings: string[]): void {
  try {
    const parsed = assertSafeOutboundUrl(rawUrl, { allowHttp: true })
    if (parsed.protocol === 'http:') {
      warnings.push(`${label} "${rawUrl}" uses plain http:// — HTTPS is recommended for marketplace connectors.`)
    }
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      errors.push(
        `${label} "${rawUrl}" is not allowed: ${err.message} — marketplace connectors must not target internal/private networks (SSRF protection).`,
      )
    } else {
      errors.push(`${label} "${rawUrl}" could not be validated.`)
    }
  }
}

/**
 * Validate a connector manifest before publishing to the marketplace.
 *
 * Checks:
 *  1. Every URL field (base URL, optional icon URL, and any absolute URL
 *     embedded in operations) passes outbound-URL safety — internal,
 *     private, link-local, and cloud-metadata targets are hard errors,
 *     including encoded forms (hex/octal/decimal IPv4 hosts) which the
 *     WHATWG URL parser normalizes before the check.
 *  2. No operation field names look like secret exfiltration (warnings)
 *  3. Operations array is not empty
 *  4. Connector name and key are valid
 *  5. Auth type is one of the supported values
 */
export function validateConnectorManifest(params: {
  name: string
  key: string
  baseUrl: string
  authType: string
  operations: unknown[]
  /** Optional icon URL submitted with the marketplace listing. */
  iconUrl?: string
}): ConnectorManifestValidation {
  const errors: string[] = []
  const warnings: string[] = []

  // 1. SSRF: every URL field must pass outbound-URL safety.
  const urlFields: Array<{ label: string; url: string }> = []
  if (params.baseUrl) {
    urlFields.push({ label: 'Base URL', url: params.baseUrl })
  } else {
    errors.push('Connector must define a base URL.')
  }
  if (params.iconUrl) urlFields.push({ label: 'Icon URL', url: params.iconUrl })
  for (const { label, url } of collectOperationUrls(params.operations)) {
    urlFields.push({ label, url })
  }

  for (const { label, url } of urlFields) {
    checkManifestUrl(label, url, errors, warnings)
  }

  // 2. Secret exfiltration: check operation field names
  if (Array.isArray(params.operations)) {
    for (const op of params.operations) {
      if (op && typeof op === 'object') {
        const fields = (op as Record<string, unknown>).fields
        if (Array.isArray(fields)) {
          for (const field of fields) {
            if (field && typeof field === 'object') {
              const name = (field as Record<string, unknown>).name as string | undefined
              if (name && SUSPICIOUS_FIELD_NAMES.some(p => p.test(name))) {
                warnings.push(`Operation field "${name}" looks like a secret — ensure it's not exfiltrating credentials.`)
              }
            }
          }
        }
      }
    }
  }

  // 3. Operations must not be empty
  if (!Array.isArray(params.operations) || params.operations.length === 0) {
    errors.push('Connector must define at least one operation.')
  }

  // 4. Name and key validation
  if (!params.name || params.name.length < 1 || params.name.length > 120) {
    errors.push('Connector name must be 1-120 characters.')
  }
  if (!params.key || !/^[a-z0-9][a-z0-9_-]{1,79}$/.test(params.key)) {
    errors.push('Connector key must be lowercase alphanumeric with hyphens/underscores (2-80 chars).')
  }

  // 5. Auth type validation
  const validAuthTypes = ['none', 'api_key', 'bearer_token', 'basic_auth']
  if (!validAuthTypes.includes(params.authType)) {
    errors.push(`Auth type "${params.authType}" is not supported. Use one of: ${validAuthTypes.join(', ')}.`)
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  }
}

/**
 * Check whether a package version string follows semantic versioning.
 * Used by the marketplace review to ensure version compatibility.
 */
export function isValidSemanticVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(-[a-z0-9.]+)?(\+[a-z0-9.]+)?$/i.test(version)
}
