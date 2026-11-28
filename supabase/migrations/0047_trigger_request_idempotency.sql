-- Idempotency for API-triggered workflow executions. A caller-provided key is
-- scoped to a workflow and bound to the sanitized request digest, so retries
-- converge on the original durable execution without suppressing a different
-- request that accidentally reuses the same key.
alter table public.executions
  add column if not exists trigger_idempotency_key text,
  add column if not exists trigger_request_hash text;

alter table public.executions
  drop constraint if exists executions_trigger_idempotency_key_length;
alter table public.executions
  add constraint executions_trigger_idempotency_key_length
  check (trigger_idempotency_key is null or length(trigger_idempotency_key) between 1 and 200);

alter table public.executions
  drop constraint if exists executions_trigger_request_hash_format;
alter table public.executions
  add constraint executions_trigger_request_hash_format
  check (trigger_request_hash is null or trigger_request_hash ~ '^[a-f0-9]{64}$');

create unique index if not exists idx_executions_trigger_idempotency
  on public.executions(workflow_id, trigger_idempotency_key)
  where trigger_idempotency_key is not null;


alter table public.executions
  drop constraint if exists executions_trigger_idempotency_pair;
alter table public.executions
  add constraint executions_trigger_idempotency_pair
  check ((trigger_idempotency_key is null and trigger_request_hash is null)
      or (trigger_idempotency_key is not null and trigger_request_hash is not null));
