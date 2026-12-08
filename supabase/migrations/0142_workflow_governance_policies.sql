-- 0142_workflow_governance_policies.sql
-- Workflow portfolio governance (the org-level half of Track 3's story).
--
-- Track 3 made per-draft risk deterministic: the canonical side-effect
-- classifier, credential-gap analysis and publish requirements all answer
-- "what does ONE draft do to the outside world". This migration adds the
-- org-level half: named, reusable policy packs that an organization enables
-- once and that the portfolio scan then evaluates against EVERY workflow it
-- owns — not only at the publish moment of a single draft.
--
-- What this migration buys:
--   1. Policy packs: a name, a description, a rules object and a scope.
--      Rules are strictly typed booleans (see GovernanceRulesSchema in
--      src/services/workflow-governance.ts); the API layer owns rule typing
--      with zod, the database owns tenancy and scope integrity.
--   2. Scope: either org-wide (project_id IS NULL) or bound to one project.
--      A policy bound to a project applies only to that project's workflows;
--      org-wide policies apply to every workflow in the organization.
--   3. Tenancy: org_id is mandatory and cascades with the organization;
--      project_id cascades with the project. RLS mirrors the repository
--      convention (is_org_member). The API additionally enforces owner/admin
--      for writes and member for reads.
--   4. One policy per (org, scope, name): a unique expression index keeps
--      names unambiguous at each scope without blocking the same name at a
--      different scope.
--
-- Strictly additive: one new table, its indexes, its RLS policy and its
-- updated_at trigger. No existing table, column or row is touched.

create table if not exists workflow_governance_policies (
  id text primary key default ('wgp-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text not null references organizations(id) on delete cascade,
  project_id text references projects(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  description text not null default '' check (length(description) <= 2000),
  rules jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Names are unique per (org, scope). coalesce(project_id, '') lets an
-- org-wide policy and a project-scoped policy coexist under the same name.
create unique index if not exists idx_wgp_org_scope_name
  on workflow_governance_policies (org_id, coalesce(project_id, ''), name);
create index if not exists idx_wgp_org_enabled
  on workflow_governance_policies (org_id, enabled);

alter table workflow_governance_policies enable row level security;
create policy workflow_governance_policies_member on workflow_governance_policies
  for all
  using (is_org_member(org_id))
  with check (is_org_member(org_id));

drop trigger if exists workflow_governance_policies_set_updated_at on workflow_governance_policies;
create trigger workflow_governance_policies_set_updated_at
  before update on workflow_governance_policies
  for each row execute function public.set_updated_at();
