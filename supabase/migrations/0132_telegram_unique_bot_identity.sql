-- A bot token may be duplicated in multiple encrypted credential records.
-- Telegram still allows only one webhook URL per bot, so uniqueness must use
-- Telegram's stable bot ID, not only the credential row ID.
alter table public.webhooks
  add column if not exists telegram_bot_id bigint;

create unique index if not exists idx_webhooks_telegram_bot_identity
  on public.webhooks(telegram_bot_id)
  where telegram_bot_id is not null;

comment on column public.webhooks.telegram_bot_id is
  'Stable Telegram bot ID resolved from getMe; enforces one managed webhook across duplicate credential records.';
