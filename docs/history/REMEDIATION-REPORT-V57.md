# LaylaFlow Security Audit Remediation — v57 (external audit sweep)

Full-codebase security audit (HEAD `e04c2a4`, 1,349 commits) followed by a
remediation campaign across 9 commits on `main`, covering every severity
level found: 2 critical/high, 1 CI-integrity, 6 medium, and the low-severity
tail.

## Implemented (by roadmap item)

### 1. Public docs-chat AI endpoint hardened (H-1, commit `088ade5`)

- `POST /api/v1/docs/chat` previously had no authentication, spent the
  platform `OPENAI_API_KEY` directly, bypassed model gating and budget
  checks, and used a single global rate-limit bucket (`'docs-chat'`) that
  one visitor could exhaust for everyone, failing open.
- Now: per-IP rate limiting keyed hop-count-aware from forwarding headers
  (`getClientIp`), failing closed (503) when the limiter is unavailable,
  16 KB bounded request body, 500-char question cap, hard model/token caps
  (`gpt-4o-mini`, 300 max tokens), and a docs-only fallback answer when no
  AI key is configured — no unauthenticated platform spend is possible.
  This also fixed the failing `127-provider-call-sites.test.ts` contract
  test.

### 2. CI restored to green (H-3, commit `1c4b82f`)

- Removed the conditionally-invoked `useCallback` in
  `data-pinning-button.tsx` (rules-of-hooks violation) and the
  setState-in-effect in `node-comments-overlay.tsx`.
- Repaired `verify-production.mjs` parse handling and the stale masked
  invariants it could no longer see.
- Cleared the unused-var tail across the codebase.

### 3. Real SigV4 S3 backups (commit `51783fe`)

- `backup-sweep.ts` previously reported success without uploading anything
  (no AWS SDK, no signing). Now performs a REAL SigV4-signed PUT Object —
  hand-rolled signing (no SDK dependency) validated against the AWS
  SigV4 documentation test vector — and fails the backup run when the
  upload fails instead of faking completion.
- Also chained the audit log (hash-linked entries) and added connector
  manifest validation.

### 4. SSRF-safe provider fetches + replay protection (commit `636bd45`)

- All AI/provider/outbound node call sites now route through `safeFetch`,
  which resolves the host once, validates every DNS answer, and connects
  to the validated IP (no DNS rebinding). Applies to
  `ai-orchestrator.ts`, `rag-service.ts`, and every executor
  (`node-executors/{ai,http,integrations}.ts`), with the local-AI-loopback
  exception modeled explicitly (`allowHttp`/`allowPrivate` opt-in).
- LaylaFlow inbound webhooks now REQUIRE the timestamped HMAC contract
  (`x-webhook-timestamp` signing `{timestamp}.{body}`) by default; legacy
  body-only signatures are accepted only when
  `WEBHOOK_REQUIRE_TIMESTAMP=false`.
- Paystack webhook gained a hash-based replay guard (migration
  `0100_paystack_webhook_replay_guard.sql`): the raw-body hash is recorded
  before processing; duplicates are rejected via unique violation and any
  record failure fails CLOSED (the event is not processed).

### 5. Edge headers + CSP (commit `de6d7e5`)

- `Caddyfile` now sends static security headers (nosniff, X-Frame-Options
  DENY, strict Referrer-Policy, locked-down Permissions-Policy, COOP,
  CORP), documents the TLS-termination requirement for the `:81` listener,
  and keeps HSTS disabled until Caddy itself terminates TLS (HSTS over
  plain HTTP is harmful).
- Content-Security-Policy is applied at the app level (`src/proxy.ts`) so
  the policy can react to the runtime environment.
- The expression evaluator's computed string access now obeys the same
  property allowlist as dot access (closed the bracket-access bypass in
  `safe-evaluator.ts`).

### 6. TypeScript strictness (commit `bec2971`)

- `noImplicitAny: true` enabled.
- All test suites included in typecheck.

### 7. Sensitive-column encryption (commit `af0fb5a`)

- Sensitive columns encrypted end-to-end with AAD-bound ciphertext and
  key-rotation-ready key management (`src/services/data-encryption.ts`).

### 8. God-module split (commit `411b9f0`)

- The 1,430-line `node-executor-registry.ts` split into focused executor
  modules (`node-executors/{ai,http,integrations,logic,triggers,shared}.ts`)
  with layer boundaries enforced.

### Hygiene (commit `354f0b0`)

- Dead code removed (services barrel, unused `DataPinningButton`, unused
  `sharp` dependency, and related unused-var tail).

## Rate-limiter posture (low-severity tail)

- `checkRateLimit` fails CLOSED in production when the distributed limiter
  is unavailable (throws; routes surface 503) and falls back to the
  in-memory limiter in non-production. Sensitive spend-bearing routes
  (docs-chat, auth) explicitly fail closed regardless of environment.

## Verification performed in this environment (fresh clone of `main` @ `411b9f0`)

- `bun test`: 2,423 pass, 0 fail (11,582 expect() calls, 241 files) —
  up from 2,366 pass / 1 fail at audit baseline.
- `bun run typecheck` (`tsc --noEmit`): clean, 0 errors.
- `bun run lint`: 0 errors, 9 warnings (all in `tests/load/*.js` load-test
  scripts, non-blocking).
- Spot-checks of the committed fixes in actual code (docs/chat route,
  Caddyfile, safeFetch call sites, Paystack replay guard, SigV4
  implementation, webhook timestamp contract, evaluator allowlist).

## Residual risk / follow-ups

- The `:81` listener still requires TLS termination at the edge before
  HSTS can be enabled; header plumbing is ready.
- The 9 remaining lint warnings live in load-test scripts only.
- The GitHub token used for the audit clone was exposed in chat and should
  be revoked/rotated.
