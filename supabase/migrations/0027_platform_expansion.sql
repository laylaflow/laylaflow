-- FlowPilot platform expansion: marketplace, custom connectors, templates,
-- schedules, human approvals, and business conversations.

create table if not exists custom_connectors (
  id text primary key default ('cc-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  key text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,79}$'),
  description text not null default '',
  base_url text not null,
  auth_type text not null check (auth_type in ('none','api_key','bearer_token','basic_auth')),
  auth_config jsonb not null default '{}'::jsonb,
  operations jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft','published','disabled')),
  version integer not null default 1 check (version > 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(org_id, key)
);

create table if not exists workflow_templates (
  id text primary key default ('tpl-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text references organizations(id) on delete cascade,
  name text not null,
  description text not null default '',
  category text not null default 'Business Automation',
  tags text[] not null default '{}',
  definition jsonb not null,
  is_public boolean not null default false,
  is_featured boolean not null default false,
  install_count bigint not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists workflow_schedules (
  id text primary key default ('sch-' || replace(gen_random_uuid()::text, '-', '')),
  workflow_id text not null references workflows(id) on delete cascade,
  org_id text not null references organizations(id) on delete cascade,
  cron text not null check (length(cron) between 5 and 120),
  timezone text not null default 'UTC',
  enabled boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workflow_id)
);

create table if not exists human_approvals (
  id text primary key default ('apr-' || replace(gen_random_uuid()::text, '-', '')),
  execution_id text not null references executions(id) on delete cascade,
  node_id text not null,
  org_id text not null references organizations(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','cancelled')),
  requested_by uuid references auth.users(id) on delete set null,
  approver_id uuid references auth.users(id) on delete set null,
  message text not null default '',
  request_data jsonb not null default '{}'::jsonb,
  response_data jsonb not null default '{}'::jsonb,
  expires_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists contacts (
  id text primary key default ('ct-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  external_id text,
  name text not null default '',
  email text not null default '',
  phone text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(org_id, external_id)
);

create table if not exists conversations (
  id text primary key default ('conv-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  contact_id text not null references contacts(id) on delete cascade,
  channel text not null check (channel in ('internal','whatsapp','instagram','messenger','sms','email','telegram')),
  status text not null default 'open' check (status in ('open','pending','closed')),
  assigned_to uuid references auth.users(id) on delete set null,
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(contact_id, channel)
);

create table if not exists conversation_messages (
  id text primary key default ('msg-' || replace(gen_random_uuid()::text, '-', '')),
  conversation_id text not null references conversations(id) on delete cascade,
  org_id text not null references organizations(id) on delete cascade,
  direction text not null check (direction in ('inbound','outbound','system')),
  sender_type text not null check (sender_type in ('contact','user','bot','system')),
  sender_id uuid references auth.users(id) on delete set null,
  content text not null,
  external_id text,
  status text not null default 'sent' check (status in ('queued','sent','delivered','failed','read')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_custom_connectors_org on custom_connectors(org_id, updated_at desc);
create index if not exists idx_workflow_templates_visibility on workflow_templates(is_public, is_featured, created_at desc);
create index if not exists idx_workflow_templates_org on workflow_templates(org_id, updated_at desc);
create index if not exists idx_schedules_org_enabled on workflow_schedules(org_id, enabled, next_run_at);
create index if not exists idx_approvals_org_status on human_approvals(org_id, status, created_at desc);
create index if not exists idx_contacts_org_updated on contacts(org_id, updated_at desc);
create index if not exists idx_conversations_org_updated on conversations(org_id, updated_at desc);
create index if not exists idx_messages_conversation_created on conversation_messages(conversation_id, created_at asc);

alter table custom_connectors enable row level security;
alter table workflow_templates enable row level security;
alter table workflow_schedules enable row level security;
alter table human_approvals enable row level security;
alter table contacts enable row level security;
alter table conversations enable row level security;
alter table conversation_messages enable row level security;

-- API is the only mutation/data plane. No direct client table privileges.
revoke all on custom_connectors, workflow_templates, workflow_schedules, human_approvals, contacts, conversations, conversation_messages from public, anon, authenticated;
grant all on custom_connectors, workflow_templates, workflow_schedules, human_approvals, contacts, conversations, conversation_messages to service_role;

create or replace function public.install_workflow_template(
  p_template_id text,
  p_project_id text,
  p_workflow_id text,
  p_name text,
  p_user_id uuid
)
returns public.workflows
language plpgsql
security definer
set search_path = public
as $$
declare
  tpl public.workflow_templates;
  result_workflow public.workflows;
  org_for_project text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service_role required';
  end if;

  select * into tpl from public.workflow_templates where id = p_template_id and (is_public or org_id = (select p.org_id from public.projects p where p.id = p_project_id));
  if tpl.id is null then raise exception 'Template not found'; end if;

  select p.org_id into org_for_project from public.projects p where p.id = p_project_id;
  if org_for_project is null then raise exception 'Project not found'; end if;

  insert into public.workflows(id, name, description, project_id, definition, version, is_active, is_valid, is_template, template_category)
  values(p_workflow_id, left(p_name,200), tpl.description, p_project_id, tpl.definition, 1, false, false, false, tpl.category)
  returning * into result_workflow;

  insert into public.workflow_versions(id, workflow_id, version, definition, created_by)
  values('wfv-' || replace(gen_random_uuid()::text, '-', ''), result_workflow.id, 1, tpl.definition, p_user_id);

  update public.workflow_templates set install_count = install_count + 1, updated_at = now() where id = tpl.id;
  return result_workflow;
end;
$$;

revoke all on function public.install_workflow_template(text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.install_workflow_template(text,text,text,text,uuid) to service_role;

-- Seed high-value templates. They use only first-party FlowPilot node types.
insert into public.workflow_templates(name, description, category, tags, definition, is_public, is_featured)
select * from (values
  ('Lead Intake & Qualification','Capture a lead, qualify it with rules/AI, then route it for follow-up.','Sales',array['lead','sales','ai'],jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('id','trigger','type','trigger','position',jsonb_build_object('x',0,'y',100),'data',jsonb_build_object('label','New Lead')),jsonb_build_object('id','qualify','type','condition','position',jsonb_build_object('x',260,'y',100),'data',jsonb_build_object('label','Qualify Lead','condition','input.score >= 50')),jsonb_build_object('id','agent','type','ai_agent','position',jsonb_build_object('x',520,'y',20),'data',jsonb_build_object('label','AI Follow-up'))), 'edges',jsonb_build_array(jsonb_build_object('id','e1','source','trigger','target','qualify'),jsonb_build_object('id','e2','source','qualify','target','agent','sourceHandle','true')), 'variables',jsonb_build_array()), true, true),
  ('Customer Support Triage','Classify an incoming request and route urgent issues to a human.','Customer Support',array['support','triage','human'],jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('id','trigger','type','webhook_trigger','position',jsonb_build_object('x',0,'y',100),'data',jsonb_build_object('label','Support Request')),jsonb_build_object('id','classify','type','ai_agent','position',jsonb_build_object('x',260,'y',100),'data',jsonb_build_object('label','Classify')),jsonb_build_object('id','approval','type','human_approval','position',jsonb_build_object('x',520,'y',100),'data',jsonb_build_object('label','Human Escalation','message','A human reviewer must approve this case','expiresInMinutes',1440))), 'edges',jsonb_build_array(jsonb_build_object('id','e1','source','trigger','target','classify'),jsonb_build_object('id','e2','source','classify','target','approval')), 'variables',jsonb_build_array()), true, false),
  ('Daily Operations Digest','Run a daily automation and summarize operational data.','Operations',array['daily','reporting','ai'],jsonb_build_object('nodes',jsonb_build_array(jsonb_build_object('id','schedule','type','trigger','position',jsonb_build_object('x',0,'y',100),'data',jsonb_build_object('label','Daily 08:00 UTC','cron','0 8 * * *','timezone','UTC')),jsonb_build_object('id','summary','type','ai_agent','position',jsonb_build_object('x',320,'y',100),'data',jsonb_build_object('label','Summarize Operations'))), 'edges',jsonb_build_array(jsonb_build_object('id','e1','source','schedule','target','summary')), 'variables',jsonb_build_array()), true, false)
) as seed(name,description,category,tags,definition,is_public,is_featured)
where not exists (select 1 from public.workflow_templates t where t.name = seed.name);

