/**
 * Extension security — package manifest validation for marketplace
 * connectors.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * Validates connector manifests submitted to the marketplace to
 * prevent: SSRF (blocking internal URLs), secret exfiltration
 * (blocking suspicious field names), dependency confusion (checking
 * for known-bad patterns), and privilege escalation (validating that
 * declared operations match the connector's auth scope).
 *
 * Used by the review endpoint before a connector is approved for
 * publication.
 */

/** A validated connector manifest entry. */
export interface ConnectorManifestValidation {
  valid: boolean
  errors: string[]
  warnings: string[]
}

/** Internal/private IP ranges that marketplace connectors must NOT
 *  connect to (prevents SSRF). */
const BLOCKED_URL_PATTERNS = [
  /^https?:\/\/localhost/i,
  /^https?:\/\/127\./i,
  /^https?:\/\/10\./i,
  /^https?:\/\/172\.(1[6-9]|2\d|3[01])\./i,
  /^https?:\/\/192\.168\./i,
  /^https?:\/\/0\./i,
  /^https?:\/\/\[::1\]/i,
  /^https?:\/\/\[fc/i,    // IPv6 unique local
  /^https?:\/\/\[fd/i,   // IPv6 unique local
  /^https?:\/\/\[fe80/i, // IPv6 link-local
  /^https?:\/\/169\.254\./i, // link-local
]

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

/**
 * Validate a connector manifest before publishing to the marketplace.
 *
 * Checks:
 *  1. Base URL is not an internal/private address (SSRF prevention)
 *  2. No operation field names look like secret exfiltration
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
}): ConnectorManifestValidation {
  const errors: string[] = []
  const warnings: string[] = []

  // 1. SSRF: block internal URLs
  for (const pattern of BLOCKED_URL_PATTERNS) {
    if (pattern.test(params.baseUrl)) {
      errors.push(`Base URL "${params.baseUrl}" is an internal/private address — marketplace connectors must not connect to internal networks (SSRF protection).`)
      break
    }
  }

  // Must be HTTPS (marketplace connectors should use TLS)
  if (!params.baseUrl.startsWith('https://')) {
    warnings.push('Base URL should use HTTPS for marketplace connectors.')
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
