# Native webhook subscriptions

LaylaFlow can push platform events to your own HTTPS endpoints. A
subscription is an org-level webhook receiver: you register an endpoint,
pick the event types you care about, and LaylaFlow delivers every matching
event as a signed HTTP POST.

This is the outbound complement to the existing inbound trigger webhooks
(providers → LaylaFlow): inbound webhooks start workflows, event
subscriptions tell *your* systems what happened inside LaylaFlow.

## Event catalog (v1, `api_version 2026-11-01`)

| Event | Delivered when |
| --- | --- |
| `execution.completed` | A workflow execution finished successfully |
| `execution.failed` | A workflow execution failed, timed out or was cancelled after starting |
| `workflow.published` | A workflow was activated (published) in the organization |
| `credential.rotated` | A stored OAuth2 credential token was refreshed/rotated |
| `subscription.test` | You pressed "send test event" for one subscription (always delivered to that subscription, not subscribable) |

## Envelope

Every delivery body is a JSON envelope:

```json
{
  "id": "exec:ex_123:completed",
  "type": "execution.completed",
  "api_version": "2026-11-01",
  "created_at": "2026-11-20T09:00:00.000Z",
  "org_id": "org_abc",
  "data": {
    "executionId": "ex_123",
    "workflowId": "wf_456",
    "workflowName": "Nightly sync",
    "projectId": "prj_789",
    "status": "completed",
    "durationMs": 4210,
    "finishedAt": "2026-11-20T09:00:00.412Z"
  }
}
```

Payload discipline: envelopes carry identifiers, statuses and bounded
messages only — never trigger data, node payloads, credential material or
raw provider responses. The `id` is stable per event occurrence and unique
per subscription, so receivers can dedupe.

## HTTP contract

Delivery is a `POST` with `content-type: application/json` and:

| Header | Meaning |
| --- | --- |
| `x-webhook-signature` | Hex HMAC-SHA256 of `${timestamp}.${rawBody}` |
| `x-webhook-timestamp` | Unix seconds; signatures older than 5 minutes are stale |
| `x-laylaflow-event-id` | The envelope `id` (dedupe key; canonical for new receivers) |
| `x-laylaflow-event-type` | The envelope `type` |
| `x-laylaflow-delivery-id` | The delivery ledger row id (for support/debugging) |
| `x-laylaflow-secret-version` | Which signing secret version produced the signature (see rotation) |
| `x-flowpilot-event-id`, `x-flowpilot-event-type`, `x-flowpilot-delivery-id`, `x-flowpilot-secret-version` | Legacy compatibility headers; sent alongside the LaylaFlow headers during the transition |
| `user-agent` | `LaylaFlow-Webhooks/1.0` |

### Verifying the signature

The signing contract is identical to the one LaylaFlow uses for verifying
its *inbound* trigger webhooks, so the same helper works on both sides:

```ts
import { verifyLaylaFlowTimestampedHmac } from '@/services/webhook-signatures'

const rawBody = await req.text() // do NOT parse before verifying
const ok = verifyLaylaFlowTimestampedHmac(
  process.env.MY_LAYLAFLOW_SECRET!,
  rawBody,
  req.headers.get('x-webhook-signature'),
  req.headers.get('x-webhook-timestamp'),
)
if (!ok) return new Response('invalid signature', { status: 401 })
```

Semantics: sign `${timestamp}.${rawBody}` with HMAC-SHA256 and compare in
constant time; reject anything whose timestamp drifts more than 5 minutes
from your clock (that window covers replay).

## Delivery guarantees

- **At-least-once.** Events are recorded durably before delivery is
  attempted, and every delivery row is unique per (subscription, event), so
  duplicate emissions (inline emission + reconciliation sweep) collapse.
  New receivers should dedupe on `x-laylaflow-event-id`; existing receivers can continue using `x-flowpilot-event-id`.
- **Retries.** A delivery that does not answer `2xx` is retried with
  exponential backoff (30 s base, doubled per attempt, 1 hour cap, jitter),
  up to 12 attempts, then dead-lettered (`status: dead` in the ledger).
  `410 Gone` counts as acknowledged: the endpoint explicitly retired
  itself, so it is not retried.
- **Auto-pause.** After 25 consecutive failed deliveries a subscription is
  paused automatically (`status: paused`, `paused_reason:
  auto_paused_sustained_failures`) and deliveries are held, not counted.
  Resuming is explicit: `PATCH` the subscription with `status: "active"`
  (this clears the failure streak). A delivered delivery resets the streak.
- **Crash recovery.** A delivery row stuck in `delivering` (worker crash
  mid-flight) is requeued by the reconciliation sweep; due deliveries whose
  queue job was lost are re-enqueued by the same sweep.

## API

All routes are organization-scoped; mutations require owner or admin.

| Method & path | Purpose |
| --- | --- |
| `GET /api/v1/event-subscriptions?projectId=` | List subscriptions (safe fields only) |
| `POST /api/v1/event-subscriptions` | Create `{ projectId, name, endpointUrl, eventTypes }` — returns the signing secret exactly once |
| `GET /api/v1/event-subscriptions/[id]` | Read one subscription |
| `PATCH /api/v1/event-subscriptions/[id]` | Update name/endpointUrl/eventTypes, or set `status: "active" \| "disabled"` |
| `DELETE /api/v1/event-subscriptions/[id]` | Delete (delivery history cascades) |
| `POST /api/v1/event-subscriptions/[id]/rotate-secret` | New signing secret, bumped `secret_version` (returned once) |
| `POST /api/v1/event-subscriptions/[id]/test` | Send a `subscription.test` delivery (max 10/hour per subscription) |
| `GET /api/v1/event-subscriptions/[id]/deliveries` | Delivery ledger, newest first |
| `POST /api/v1/event-subscriptions/[id]/deliveries/[deliveryId]/redeliver` | Requeue a failed/dead delivery |

Plan limits: Free 2 subscriptions, Pro 25, Enterprise unlimited.

## Constraints and security posture

- Endpoints must be **https**; plain-HTTP endpoints are rejected at create
  and update time.
- Delivery always goes through the hardened outbound fetch (`safeFetch`):
  one DNS resolution whose every answer is validated against the private-IP
  blocklist (DNS-rebinding safe), the connection pinned to that IP with the
  original hostname preserved for SNI/TLS verification, and redirects never
  followed. A user-controlled endpoint cannot be used to reach the
  deployment's internal network or cloud metadata.
- Signing secrets are stored only inside the encrypted credential vault
  envelope; they are never returned by any list/read/gate query and are
  decrypted only inside the delivery worker.
- **Secret rotation:** deliveries carry both `x-laylaflow-secret-version` and the legacy `x-flowpilot-secret-version`.
  After rotating, keep accepting the previous version for your rotation
  window (in-flight deliveries signed before rotation are valid for the
  5-minute signature tolerance), then retire it.
- Every database read and write is scoped by `org_id` alongside the
  resource id; the tables are RLS-enabled with no grants to
  `anon`/`authenticated` (service-role only, mirroring the 0127 posture).
