-- FlowPilot production schema. Supabase/Postgres is the single source of truth.
-- This migration intentionally replaces the obsolete SQLite/Prisma deployment model.

create extension if not exists vector with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists organizations (
  id text primary key,
  name text not null,
  slug text not null unique,
  plan text not null default 'free',
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  display_name text not null default '',
  avatar_url text not null default '',
  org_id text references organizations(id) on delete set null,
  role text not null default 'member' check (role in ('owner','admin','member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists organization_members (
  id text primary key default ('member-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  email text not null,
  role text not null default 'member' check (role in ('owner','admin','member')),
  status text not null default 'active' check (status in ('active','invited','suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, email)
);

create table if not exists projects (
  id text primary key,
  name text not null,
  description text not null default '',
  org_id text not null references organizations(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflows (
  id text primary key,
  name text not null,
  description text not null default '',
  project_id text not null references projects(id) on delete cascade,
  definition jsonb not null default '{"nodes":[],"edges":[],"variables":[]}'::jsonb,
  version integer not null default 1 check (version > 0),
  is_active boolean not null default false,
  is_valid boolean not null default false,
  validation_errors jsonb not null default '[]'::jsonb,
  is_template boolean not null default false,
  template_category text,
  last_execution_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_versions (
  id text primary key default ('wfv-' || replace(gen_random_uuid()::text, '-', '')),
  workflow_id text not null references workflows(id) on delete cascade,
  version integer not null check (version > 0),
  definition jsonb not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workflow_id, version)
);

create table if not exists executions (
  id text primary key,
  workflow_id text not null references workflows(id) on delete cascade,
  project_id text not null references projects(id) on delete cascade,
  triggered_by text not null default 'manual',
  trigger_data jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','running','waiting','completed','failed','timeout','cancelled','interrupted')),
  context jsonb not null default '{}'::jsonb,
  current_node_id text,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms bigint,
  replay_of text references executions(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  error jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists node_executions (
  id text primary key,
  execution_id text not null references executions(id) on delete cascade,
  node_id text not null,
  node_type text not null,
  integration_id text,
  status text not null default 'pending' check (status in ('pending','running','success','error','skipped','timeout')),
  input jsonb not null default '{}'::jsonb,
  output jsonb not null default '{}'::jsonb,
  error jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms bigint,
  retry_count integer not null default 0,
  max_retries integer not null default 3,
  worker_lease_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists integrations (
  id text primary key,
  key text not null unique,
  name text not null,
  description text not null default '',
  category text not null default 'utility',
  auth_config jsonb not null default '{}'::jsonb,
  operations jsonb not null default '[]'::jsonb,
  triggers jsonb not null default '[]'::jsonb,
  logo_url text not null default '',
  documentation_url text not null default '',
  is_active boolean not null default true,
  is_premium boolean not null default false,
  version text not null default '1.0.0',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists credentials (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  integration_id text not null,
  name text not null,
  encrypted_data text not null,
  auth_type text not null default 'api_key',
  is_valid boolean not null default false,
  last_tested_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists knowledge_base (
  id text primary key,
  document_id text not null,
  project_id text not null references projects(id) on delete cascade,
  source text not null,
  source_path text not null default '',
  chunk_index integer not null default 0,
  chunk_count integer not null default 1,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  embedding extensions.vector(1536),
  status text not null default 'ready',
  created_at timestamptz not null default now()
);

create table if not exists webhooks (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  workflow_id text not null references workflows(id) on delete cascade,
  path text not null unique,
  secret text not null,
  integration_id text,
  is_active boolean not null default true,
  last_triggered_at timestamptz,
  trigger_count bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists environments (
  id text primary key default ('env-' || replace(gen_random_uuid()::text, '-', '')),
  project_id text not null references projects(id) on delete cascade,
  name text not null,
  key text not null,
  value text not null,
  is_secret boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, key)
);

create table if not exists oauth_states (
  state text primary key,
  integration_key text not null,
  project_id text not null references projects(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  org_id text not null references organizations(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);


create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create index if not exists idx_projects_org_id on projects(org_id);
create index if not exists idx_workflows_project_id on workflows(project_id);
create index if not exists idx_workflows_active on workflows(project_id, is_active);
create index if not exists idx_executions_project_created on executions(project_id, created_at desc);
create index if not exists idx_executions_workflow_created on executions(workflow_id, created_at desc);
create index if not exists idx_executions_status_started on executions(status, started_at);
create index if not exists idx_node_executions_execution on node_executions(execution_id, started_at);
create index if not exists idx_node_executions_worker_lease on node_executions(worker_lease_id) where worker_lease_id is not null;
create index if not exists idx_credentials_project on credentials(project_id);
create index if not exists idx_knowledge_base_project on knowledge_base(project_id, created_at desc);
create index if not exists idx_knowledge_base_document on knowledge_base(project_id, document_id, chunk_index);
create index if not exists idx_webhooks_project on webhooks(project_id);
create index if not exists idx_oauth_states_expires on oauth_states(expires_at);
create index if not exists idx_organization_members_org on organization_members(org_id);

create index if not exists knowledge_base_embedding_hnsw
  on knowledge_base using hnsw (embedding extensions.vector_cosine_ops)
  where embedding is not null;

create or replace function match_knowledge_base(
  p_project_id text,
  p_query_embedding extensions.vector(1536),
  p_match_count integer default 5,
  p_min_score real default 0.5
)
returns table(content text, source text, score real)
language sql
stable
security definer
set search_path = public, extensions
as $$
  select kb.content,
         kb.source,
         (1 - (kb.embedding <=> p_query_embedding))::real as score
  from knowledge_base kb
  where kb.project_id = p_project_id
    and kb.embedding is not null
    and (
      auth.role() = 'service_role'
      or exists (
        select 1
        from projects p
        join organization_members m on m.org_id = p.org_id
        where p.id = p_project_id
          and m.user_id = auth.uid()
          and m.status = 'active'
      )
    )
    and (1 - (kb.embedding <=> p_query_embedding)) >= p_min_score
  order by kb.embedding <=> p_query_embedding
  limit greatest(1, least(p_match_count, 50));
$$;

revoke all on function match_knowledge_base(text, extensions.vector(1536), integer, real) from public;
grant execute on function match_knowledge_base(text, extensions.vector(1536), integer, real) to authenticated;

-- New-user bootstrap: organization/profile/member state is created atomically
-- when a Supabase Auth user signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  org_id text;
  org_name text;
  slug_base text;
  slug_value text;
begin
  org_name := coalesce(nullif(trim(new.raw_user_meta_data->>'org_name'), ''), 'My Organization');
  slug_base := left(regexp_replace(lower(org_name), '[^a-z0-9]+', '-', 'g'), 48);
  slug_base := trim(both '-' from slug_base);
  if slug_base = '' then slug_base := 'organization'; end if;
  slug_value := slug_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  org_id := 'org-' || replace(gen_random_uuid()::text, '-', '');

  insert into organizations(id, name, slug)
  values (org_id, org_name, slug_value);

  insert into profiles(id, email, display_name, org_id, role)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'name', ''), org_id, 'owner');

  insert into organization_members(org_id, user_id, email, role, status)
  values (org_id, new.id, coalesce(new.email, ''), 'owner', 'active');

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- RLS is defense in depth. Server-side application routes use the service role
-- only after explicit organization/project authorization checks.
alter table profiles enable row level security;
alter table organizations enable row level security;
alter table organization_members enable row level security;
alter table projects enable row level security;
alter table workflows enable row level security;
alter table workflow_versions enable row level security;
alter table executions enable row level security;
alter table node_executions enable row level security;
alter table integrations enable row level security;
alter table credentials enable row level security;
alter table knowledge_base enable row level security;
alter table webhooks enable row level security;
alter table environments enable row level security;
alter table oauth_states enable row level security;

create or replace function public.is_org_member(target_org_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from organization_members m
    where m.org_id = target_org_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create policy profiles_self on profiles for select using (id = auth.uid());
create policy organizations_member on organizations for select using (is_org_member(id));
create policy organization_members_member on organization_members for select using (is_org_member(org_id));
create policy projects_member on projects for all using (is_org_member(org_id)) with check (is_org_member(org_id));
create policy workflows_member on workflows for all using (exists (select 1 from projects p where p.id = project_id and is_org_member(p.org_id))) with check (exists (select 1 from projects p where p.id = project_id and is_org_member(p.org_id)));
create policy workflow_versions_member on workflow_versions for all using (exists (select 1 from workflows w join projects p on p.id=w.project_id where w.id=workflow_id and is_org_member(p.org_id))) with check (exists (select 1 from workflows w join projects p on p.id=w.project_id where w.id=workflow_id and is_org_member(p.org_id)));
create policy executions_member on executions for all using (is_org_member((select org_id from projects where id=project_id))) with check (is_org_member((select org_id from projects where id=project_id)));
create policy node_executions_member on node_executions for all using (exists (select 1 from executions e join projects p on p.id=e.project_id where e.id=execution_id and is_org_member(p.org_id))) with check (exists (select 1 from executions e join projects p on p.id=e.project_id where e.id=execution_id and is_org_member(p.org_id)));
create policy integrations_public_read on integrations for select using (is_active = true);
create policy credentials_member on credentials for all using (is_org_member((select org_id from projects where id=project_id))) with check (is_org_member((select org_id from projects where id=project_id)));
create policy knowledge_base_member on knowledge_base for all using (is_org_member((select org_id from projects where id=project_id))) with check (is_org_member((select org_id from projects where id=project_id)));
create policy webhooks_member on webhooks for all using (is_org_member((select org_id from projects where id=project_id))) with check (is_org_member((select org_id from projects where id=project_id)));
create policy environments_member on environments for all using (is_org_member((select org_id from projects where id=project_id))) with check (is_org_member((select org_id from projects where id=project_id)));
create policy oauth_states_owner on oauth_states for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop trigger if exists organizations_set_updated_at on organizations;
create trigger organizations_set_updated_at before update on organizations for each row execute function public.set_updated_at();

drop trigger if exists profiles_set_updated_at on profiles;
create trigger profiles_set_updated_at before update on profiles for each row execute function public.set_updated_at();

drop trigger if exists organization_members_set_updated_at on organization_members;
create trigger organization_members_set_updated_at before update on organization_members for each row execute function public.set_updated_at();

drop trigger if exists projects_set_updated_at on projects;
create trigger projects_set_updated_at before update on projects for each row execute function public.set_updated_at();

drop trigger if exists workflows_set_updated_at on workflows;
create trigger workflows_set_updated_at before update on workflows for each row execute function public.set_updated_at();

drop trigger if exists integrations_set_updated_at on integrations;
create trigger integrations_set_updated_at before update on integrations for each row execute function public.set_updated_at();

drop trigger if exists credentials_set_updated_at on credentials;
create trigger credentials_set_updated_at before update on credentials for each row execute function public.set_updated_at();

drop trigger if exists webhooks_set_updated_at on webhooks;
create trigger webhooks_set_updated_at before update on webhooks for each row execute function public.set_updated_at();

drop trigger if exists environments_set_updated_at on environments;
create trigger environments_set_updated_at before update on environments for each row execute function public.set_updated_at();
