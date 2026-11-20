-- Telegram permits one active webhook URL per bot token. Enforce one managed
-- FlowPilot endpoint per project credential to avoid silently replacing hooks.
alter table public.webhooks
  add column if not exists telegram_credential_id text references public.credentials(id) on delete set null;

create unique index if not exists idx_webhooks_telegram_managed_bot
  on public.webhooks(telegram_credential_id)
  where telegram_credential_id is not null;

comment on column public.webhooks.telegram_credential_id is
  'Project-scoped encrypted Telegram bot-token credential managing this bot webhook.';
