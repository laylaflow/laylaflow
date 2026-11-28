-- Metadata-only attribution for the AI budget ledger. Never store prompts, outputs,
-- credentials, provider request bodies, or user-supplied tool arguments here.
alter table public.ai_budget_reservations
  add column if not exists operation text not null default 'ai_operation',
  add column if not exists provider text,
  add column if not exists model text;

alter table public.ai_budget_reservations
  add constraint ai_budget_reservations_operation_length_check
    check (char_length(operation) between 1 and 80),
  add constraint ai_budget_reservations_provider_length_check
    check (provider is null or char_length(provider) between 1 and 80),
  add constraint ai_budget_reservations_model_length_check
    check (model is null or char_length(model) between 1 and 120);

create index if not exists idx_ai_budget_reservations_org_operation_created
  on public.ai_budget_reservations (org_id, operation, created_at desc);

comment on column public.ai_budget_reservations.operation is 'Sanitized operation category; never prompt content.';
comment on column public.ai_budget_reservations.provider is 'Provider identifier only; never credentials or endpoint secrets.';
comment on column public.ai_budget_reservations.model is 'Model identifier only; never request or response content.';
