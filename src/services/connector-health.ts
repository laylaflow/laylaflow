import { liveVerificationFor, type LiveVerification } from '@/services/connector-live-verification'
import type { ContractReport } from '@/services/connector-verification'

/**
 * What the connector health workspace shows for each priority connector.
 *
 *  - live_verified      someone ran read operations against the real provider and recorded the evidence
 *  - contract_verified  the connector passes the mocked-provider contract checks. This is NOT live verification:
 *                       it proves the connector classifies failures, honours Retry-After, stops on abort and does not
 *                       leak or misdirect credentials. It does not prove the provider accepts our requests.
 *  - unverified         no contract snapshot for this connector
 *  - failing            a contract check fails, or every credential this organization stored for it is invalid
 */
export type ConnectorVerificationStatus = 'live_verified' | 'contract_verified' | 'unverified' | 'failing'

export interface CredentialHealthInput {
  id: string
  integration_id: string
  name: string
  is_valid: boolean | null
  last_tested_at: string | null
  last_error: string | null
  token_expires_at: string | null
  token_refresh_error: string | null
}

export interface ContractSnapshot {
  generatedAt: string
  reports: ContractReport[]
}

export interface ConnectorCredentialSummary {
  id: string
  name: string
  authStatus: 'valid' | 'invalid' | 'expired' | 'untested'
  lastTestedAt: string | null
  /** A short, safe category. The provider's raw error text is never forwarded to the browser. */
  problem: string | null
}

export interface ConnectorHealthEntry {
  integration: string
  status: ConnectorVerificationStatus
  /** Operations the contract checks exercised (read-only). */
  contractOperations: string[]
  failedChecks: Array<{ id: string; detail: string }>
  contractCheckedAt: string | null
  liveVerifiedOn: string | null
  liveVerifiedOperations: string[]
  liveEvidence: string | null
  credentials: ConnectorCredentialSummary[]
  recentFailures: number
  remediation: string
}

/** Credential problems are reduced to a fixed vocabulary: provider error text can echo request details. */
function credentialProblem(c: CredentialHealthInput, now: number): ConnectorCredentialSummary['problem'] {
  if (c.token_expires_at && Date.parse(c.token_expires_at) <= now) return 'The access token has expired'
  if (c.token_refresh_error) return 'The last token refresh failed. Reconnect the account'
  if (c.is_valid === false) return 'The last connection test failed. Reconnect or update the credential'
  return null
}

function summariseCredential(c: CredentialHealthInput, now: number): ConnectorCredentialSummary {
  const problem = credentialProblem(c, now)
  const expired = Boolean(c.token_expires_at && Date.parse(c.token_expires_at) <= now)
  return {
    id: c.id,
    name: c.name,
    authStatus: expired ? 'expired' : c.is_valid === false || c.token_refresh_error ? 'invalid' : c.is_valid === true && c.last_tested_at ? 'valid' : 'untested',
    lastTestedAt: c.last_tested_at,
    problem,
  }
}

function remediationFor(status: ConnectorVerificationStatus, creds: ConnectorCredentialSummary[], failed: number): string {
  if (status === 'failing') {
    if (failed > 0) return 'A contract check fails. This is a connector defect: do not rely on this connector until it is fixed.'
    return 'Every stored credential for this connector is failing. Reconnect the account, then test it again.'
  }
  if (creds.some(c => c.authStatus === 'invalid' || c.authStatus === 'expired')) return 'At least one credential needs attention. Reconnect it, then run a test.'
  if (status === 'live_verified') return 'Verified against the real provider. Re-run the live verification after any change to this connector.'
  if (status === 'contract_verified') return 'Passes the mocked-provider checks only. To mark it live verified, run scripts/verify-connector-live.ts with a sandbox account and record the evidence.'
  return 'No verification has been recorded for this connector.'
}

export interface BuildConnectorHealthInput {
  snapshot: ContractSnapshot | null
  credentials: CredentialHealthInput[]
  /** Failed executions per integration in the recent window. */
  recentFailures?: Record<string, number>
  now?: number
  registry?: Readonly<Record<string, LiveVerification>>
}

export function buildConnectorHealth(input: BuildConnectorHealthInput): ConnectorHealthEntry[] {
  const now = input.now ?? Date.now()
  const byIntegration = new Map<string, ContractReport[]>()
  for (const r of input.snapshot?.reports ?? []) byIntegration.set(r.integration, [...(byIntegration.get(r.integration) ?? []), r])
  const credsByIntegration = new Map<string, CredentialHealthInput[]>()
  for (const c of input.credentials) credsByIntegration.set(c.integration_id, [...(credsByIntegration.get(c.integration_id) ?? []), c])

  const keys = new Set<string>([...byIntegration.keys(), ...credsByIntegration.keys()])
  const entries: ConnectorHealthEntry[] = []
  for (const key of [...keys].sort()) {
    const reports = byIntegration.get(key) ?? []
    const failedChecks = reports.flatMap(r => r.checks.filter(c => !c.passed).map(c => ({ id: c.id, detail: c.detail })))
    const credentials = (credsByIntegration.get(key) ?? []).map(c => summariseCredential(c, now))
    const live = liveVerificationFor(key, input.registry)
    const allCredsBad = credentials.length > 0 && credentials.every(c => c.authStatus === 'invalid' || c.authStatus === 'expired')

    let status: ConnectorVerificationStatus
    if (failedChecks.length > 0 || allCredsBad) status = 'failing'
    else if (live) status = 'live_verified'
    else if (reports.length > 0) status = 'contract_verified'
    else status = 'unverified'

    entries.push({
      integration: key,
      status,
      contractOperations: reports.map(r => r.operation),
      failedChecks,
      contractCheckedAt: reports.length > 0 ? input.snapshot?.generatedAt ?? null : null,
      liveVerifiedOn: live?.verifiedOn ?? null,
      liveVerifiedOperations: live?.operations ?? [],
      liveEvidence: live?.evidence ?? null,
      credentials,
      recentFailures: input.recentFailures?.[key] ?? 0,
      remediation: remediationFor(status, credentials, failedChecks.length),
    })
  }
  return entries
}
