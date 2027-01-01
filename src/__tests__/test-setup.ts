/**
 * Test preload (AUDIT-008 fix).
 *
 * The real service modules (webhook-handler.ts, credential-vault.ts,
 * api-handler.ts, execution-engine.ts, ...) all transitively import
 * src/lib/db.ts, which throws at *import time* if
 * NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY /
 * SUPABASE_SERVICE_ROLE_KEY are not set (a deliberate fail-fast guard —
 * see db.ts). That's correct behavior for the running app, but it meant
 * the test suite could not import those modules at all without a live
 * Supabase project configured, so five test files reimplemented the logic
 * under test locally instead of importing and exercising the real code.
 *
 * These values are syntactically valid but point at nothing real. They
 * only need to satisfy `createClient()`'s constructor (which does not make
 * a network call) — no test in this suite performs a real Supabase network
 * request; tests that need database behavior stub `supabaseAdmin` methods
 * directly (see e.g. 02-org-isolation.test.ts).
 */
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://test-project.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key'
process.env.CREDENTIAL_ENCRYPTION_KEY ||= '0'.repeat(64) // 32 bytes hex, test-only
// The leaked-password corpus check is on by default in production but must never make a real
// outbound call from the suite: tests that exercise it stub fetch themselves and re-enable it.
process.env.LEAKED_PASSWORD_CHECK = '0'
// CI exports a random DATA_ENCRYPTION_KEY for the build and e2e steps. The suite runs in plaintext field mode
// unless a test sets its own key, so an ambient key must never change which assertions pass.
delete process.env.DATA_ENCRYPTION_KEY

// Bun keeps the first node:dns/promises mock registered in the process. Registering the shared provider
// mapping here, before any test file loads, makes every provider-host lookup deterministic no matter which
// file loads first, and the sandbox/CI needs no live DNS for fixed provider hosts.
import { mockProviderDns } from './provider-test-dns'
mockProviderDns()

import { beforeEach } from 'bun:test'
import { resetRateLimitStoreForTests } from '@/services/rate-limiter'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import { setSafeFetchForTest } from '@/lib/safe-fetch'
beforeEach(() => {
  resetRateLimitStoreForTests()
  // Provider tests replace globalThis.fetch. Route DNS-pinned public-host requests
  // through that active test double while retaining fetchToPublicHost URL validation.
  // The delegate reads globalThis.fetch at call time so beforeAll/test-level mocks work.
  setPublicHostFetchForTest((url, init) => globalThis.fetch(url, init))
  setSafeFetchForTest((url, init) => globalThis.fetch(url, init))
})
