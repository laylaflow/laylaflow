-- GitHub repository-managed webhook hooks.
-- The repository PAT remains in the encrypted project credential vault and
-- the webhook HMAC secret remains in webhooks.secret_encrypted.
alter table public.webhooks
  add column if not exists github_hook_id bigint,
  add column if not exists github_credential_id text references public.credentials(id) on delete set null,
  add column if not exists github_owner text,
  add column if not exists github_repo text;

create unique index if not exists idx_webhooks_github_remote_hook
  on public.webhooks(github_owner, github_repo, github_hook_id)
  where github_hook_id is not null;

create index if not exists idx_webhooks_github_credential_id
  on public.webhooks(github_credential_id)
  where github_credential_id is not null;

comment on column public.webhooks.github_hook_id is
  'GitHub repository webhook hook ID created for this LaylaFlow endpoint.';
comment on column public.webhooks.github_credential_id is
  'Project-scoped encrypted GitHub token credential used to manage the repository hook.';
comment on column public.webhooks.github_owner is
  'GitHub user or organization owning the repository hook.';
comment on column public.webhooks.github_repo is
  'GitHub repository name associated with the managed hook.';
