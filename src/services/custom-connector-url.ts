import { assertSafeOutboundUrl } from '@/lib/url-safety'

/** Validate and normalize a connector base URL before it is persisted. */
export function validateCustomConnectorBaseUrl(value: string): string {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('Connector base URL must not contain credentials, query parameters, or fragments')
  }
  assertSafeOutboundUrl(url.toString())
  return url.toString()
}

/**
 * Resolve a configured operation URL while preserving the connector's origin.
 * Path parameters use `{name}` placeholders and are URL-encoded before use.
 */
export function resolveCustomConnectorTarget(
  baseUrlValue: string,
  operationPathValue: string,
  input: Record<string, unknown> = {},
): string {
  const baseUrl = new URL(baseUrlValue)
  if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
    throw new Error('Connector base URL must not contain credentials, query parameters, or fragments')
  }

  let operationPath = operationPathValue.trim()
  if (!operationPath || operationPath.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(operationPath)) {
    throw new Error('Connector operation path must be relative to its configured base URL')
  }

  operationPath = operationPath.replace(/\{([A-Za-z0-9_-]+)\}/g, (_match, name: string) => {
    const value = input[name]
    if (value === undefined || value === null || typeof value === 'object') {
      throw new Error(`Missing scalar path parameter: ${name}`)
    }
    return encodeURIComponent(String(value))
  })
  if (/\{[^{}]+\}/.test(operationPath)) throw new Error('Invalid connector path parameter')

  const resolved = new URL(operationPath, baseUrl)
  if (resolved.origin !== baseUrl.origin) throw new Error('Connector operation cannot change the configured origin')
  assertSafeOutboundUrl(resolved.toString())
  return resolved.toString()
}

export function getCustomConnectorPathParameters(operationPath: string): string[] {
  return [...operationPath.matchAll(/\{([A-Za-z0-9_-]+)\}/g)].map(match => match[1])
}
