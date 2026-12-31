# Native trigger delivery: what is guaranteed today

Written from the code on `main` (December 2026), not from intent. "Verified" means covered by a test that runs the real code path with the database, network and clock faked. Nothing here has been run against a live provider.

## RSS (`rss_trigger`)
- The node is a credential-free integration of the polling event-trigger framework. `event-trigger-sync.ts` writes a `workflow_event_triggers` row for it and `event-trigger-poller.ts` polls it. Both the generic `event_trigger` node and `rss_trigger` are accepted when the poller checks that a trigger's node still exists (before this was fixed, an RSS trigger disabled itself on its first poll).
- First poll records the feed's current items and starts nothing. A later poll starts one run per new item. The checkpoint (`cursor.seen`) is stored with the trigger row and only moves when the runs were started.
- Malformed XML yields no items. HTTP errors and timeouts are classified as retryable or permanent and counted toward automatic disabling. Neither moves the checkpoint.
- Delivery is at least once per poll window; each item has an idempotency key `event:<trigger id>:rss:<hash>`, so a retried start of the same item does not create a second run.
- Verified by `415-rss-trigger-poller-e2e.test.ts`.

## Inbound email (`email_trigger`)
- Resend posts `email.received` to `/api/webhooks/email/resend`. The Svix signature (HMAC, 5 minute tolerance, timing-safe compare) is checked before the body is read.
- The notice is routed to workflows by the recipient address (`<webhook path>-<tag>@domain`; the tag is an HMAC, so addresses cannot be guessed). Each addressed workflow receives the email through its own signed webhook delivery.
- The delivery key is `email:<Resend email id>`, so a redelivery by Resend runs once per workflow. If any workflow's delivery fails with a 5xx the route answers 503 so Resend retries; workflows that already accepted the email are de-duplicated on the retry.
- Not covered by a new test in this change: the route itself end to end (existing coverage: signature and address helpers, attachments, `scripts/e2e-email-trigger.ts` against a real database).

## Payments (`payment_trigger`)
- Stripe, Paystack and Flutterwave webhooks are signature-verified by the webhook handler first, then normalised by `payment-trigger-event.ts`.
- Delivery key: `<provider>:<event type>:<event id>` per workflow webhook, reserved atomically (`reserve_webhook_delivery`) before a run starts. A repeated delivery is answered 202 without a second run.
- The node output now includes `status` (the provider's own word) and `outcome`: `succeeded`, `failed`, `pending`, `refunded` or `unknown`. A payment's own status decides over the event name, so a Flutterwave `charge.completed` carrying `failed`, or a Stripe `checkout.session.completed` with `payment_status: unpaid`, is not reported as `succeeded`. Workflows that move money or fulfil orders should branch on `outcome`.
- Receipt of a payment event only means the workflow was started. It says nothing about whether the workflow's later steps finished.
- Verified by `416-payment-trigger-outcome.test.ts`.

## Sub-workflow (`subworkflow_trigger`)
- Child runs are created by `create_subworkflow_execution` with a key derived from the parent execution and node (and loop index), and carry `parent_execution_id`. The trigger node exposes `parentExecutionId` and `inputs`.
- Not verified in this change: crash, resume and cancellation behaviour need a real Postgres and queue. See the open items in the pull request.
