#!/usr/bin/env node
// Release gate: run by the Docker build (and by `bun run gate`) so a broken type check or a failing
// security/billing test stops the image, and therefore the Railway deploy, before anything ships.
//
// The full suite still has known, unrelated baseline failures (starter templates and similar), so the gate
// runs the CRITICAL list below, which must always be green: sign-in/session isolation, billing and payment
// providers, webhook signatures and replay, SSRF guards, tenant isolation, and fail-closed run admission.
// Add a test file here when it protects money or tenant data. Never add one that is known to fail.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const CRITICAL_TESTS = [
  '04-replay-idempotent', '07-webhook-signature-401', '126-plan-limits-paystack', '163-billing-flutterwave',
  '164-billing-mpesa', '169-paypal-webhook-verification', '175-auth-reset-exchange', '177-email-verification',
  '181-two-factor', '193-billing-stripe', '279-meta-webhook', '285-root-run-billing', '319-office-runs-approvals',
  '32-url-safety', '323-office-approval-security', '324-office-intake-dedupe', '325-office-run-queue',
  '327-office-intake-isolation', '342-python-sandbox', '36-provider-webhook-signatures',
  '361-office-run-admission-fail-closed', '369-auth-session-revocations', '370-auth-session-isolation',
  '376-execution-race', '38-stripe-webhook-lifecycle', '394-billing-ledger', '401-billing-refund-webhooks',
  '42-api-token-scopes', '54-trigger-request-idempotency', '59-url-safety-dns', '62-webhook-replay-protection',
  '63-webhook-delivery-identity-ledger', '67-safe-fetch-pinning', '16-rls-lockdown',
  '101-red-team-rag-and-tenants', '258-backup-tenant-isolation', '371-second-pass-hardening', '379-office-document-extraction', '380-office-member-privileges',
].map(name => `src/__tests__/${name}.test.ts`)

function run(label, command, args) {
  console.log(`\n[release-gate] ${label}`)
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`\n[release-gate] FAILED: ${label}. The build is stopped so this does not reach production.`)
    process.exit(result.status ?? 1)
  }
}

const missing = CRITICAL_TESTS.filter(file => !existsSync(file))
if (missing.length) {
  console.error(`[release-gate] FAILED: critical test files are missing from the build context:\n  ${missing.join('\n  ')}`)
  process.exit(1)
}

run('type check (tsc --noEmit, app code)', 'node', ['--max-old-space-size=6144', 'node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.gate.json'])
run(`critical security and billing tests (${CRITICAL_TESTS.length} files)`, 'bun', ['test', ...CRITICAL_TESTS])
console.log('\n[release-gate] passed')
