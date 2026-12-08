/**
 * Probe diagnostics sink for connector testConnection failures.
 *
 * AUDIT fix: connector testConnection implementations swallow their errors
 * (`catch { return false }`), which left the credential UI able to say only
 * "Connection test failed". Each connector now records the failure reason
 * here; the registry consumes it and surfaces it through
 * integration-manager's testCredential (last_error) and its response.
 *
 * Kept as a separate module (not registry.ts) so connector files can import
 * it without a circular dependency.
 */

const probeFailures = new Map<string, string>()

/** Record why a connector's testConnection failed. */
export function recordProbeFailure(integrationKey: string, err: unknown): void {
  probeFailures.set(
    integrationKey,
    err instanceof Error ? err.message : String(err ?? 'Connection test failed'),
  )
}

/** Clear any stale failure before a new probe. */
export function clearProbeFailure(integrationKey: string): void {
  probeFailures.delete(integrationKey)
}

/** Consume the last recorded failure for an integration (cleared on read). */
export function takeProbeFailure(integrationKey: string): string | undefined {
  const message = probeFailures.get(integrationKey)
  if (message !== undefined) probeFailures.delete(integrationKey)
  return message
}
