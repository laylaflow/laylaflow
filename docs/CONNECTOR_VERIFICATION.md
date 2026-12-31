# Connector verification

Three different claims, never mixed up:

| Status | Meaning | How it is earned |
|---|---|---|
| `live_verified` | A read operation ran against the real provider and the run is recorded | Entry in `LIVE_VERIFIED` (`src/services/connector-live-verification.ts`) with date, operations and evidence |
| `contract_verified` | Passes the mocked-provider contract checks. **Not** proof the provider accepts our requests | `src/services/connector-verification.ts`, test 419 |
| `unverified` / `failing` | No checks recorded / a check or every stored credential fails | computed in `src/services/connector-health.ts` |

`LIVE_VERIFIED` is empty. No connector is live verified until someone runs the script below with a real sandbox account.

## Contract checks (each priority connector, one read-only operation)
`reaches_provider`, `credential_host_allowlist` (credentials only go to the provider's hosts), `auth_rejected` (not retryable), `rate_limited` (retryable, Retry-After honoured), `server_error` (503 retryable), `network_failure` (returned as an error, not thrown), `hang` (stops when aborted), `no_secret_leak`.
Connectors covered: Gmail, Google Sheets, Google Drive, Slack, GitHub, Stripe, Paystack, Flutterwave, Twilio, WhatsApp, HubSpot, QuickBooks.

The checks replace `globalThis.fetch` while they run, so they never run inside the API server. The health endpoint serves the committed `src/services/connector-contract-snapshot.json`; test 420 fails when it drifts from a fresh run. Regenerate with `bun scripts/generate-connector-contract-snapshot.ts`.

## Health API and workspace
`GET /api/v1/integrations/health` (owner/admin) and the **Connector Health** page (sidebar, Build group). Per connector: status, operations checked, failed checks, live verification date and evidence, recent failures in this server process, this organization's credentials (valid / invalid / expired / untested, last tested, fixed-wording problem), remediation text, and a **Test again** button (`POST /api/v1/credentials/{id}/test`). Raw provider errors and credential data are never returned.

## Verifying live
```
LAYLAFLOW_VERIFY_AUTH='{"type":"api_key","apiKey":"sk_test_..."}' bun scripts/verify-connector-live.ts stripe
```
Runs only the probe's read operation, prints a redacted response shape, and on success prints the `LIVE_VERIFIED` line to paste. Credentials come from the environment, not argv. Record the run (for example `docs/LIVE_TRIAL.md`) in the same commit.

## Defect found and fixed by this work
`read_rows` / `read_emails` were not recognised as reads, so a 503 on Google Sheets `read_rows` was reported `PROVIDER_OUTCOME_UNKNOWN` (not retryable). `read_` was added to `READ_PREFIXES` in `src/lib/write-operations.ts`.

## Not done
No connector has been run against a real provider from this environment (outbound provider hosts are blocked). Write operations are not covered by contract checks.
