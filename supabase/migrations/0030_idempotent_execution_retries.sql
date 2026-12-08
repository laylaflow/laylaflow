-- Preserve retry lineage and deduplicate concurrent retry requests.
-- Existing executions remain valid; the new key is only populated for retries.
alter table public.executions
  add column if not exists retry_request_key text;

alter table public.executions
  drop constraint if exists executions_retry_request_key_length;
alter table public.executions
  add constraint executions_retry_request_key_length
  check (retry_request_key is null or length(retry_request_key) between 1 and 200);

create unique index if not exists idx_executions_retry_idempotency
  on public.executions(replay_of, retry_request_key)
  where replay_of is not null and retry_request_key is not null;

create index if not exists idx_executions_replay_of
  on public.executions(replay_of)
  where replay_of is not null;
