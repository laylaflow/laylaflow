-- Approval escalation for Virtual Office agents.
-- A hired agent run remembers which office role hired it, and a proposal remembers when it was
-- escalated, so the worker can apply the role's escalation rules exactly once per proposal.
-- Additive only: nullable columns, no data rewrite, no new grants.
alter table public.agent_runs
  add column if not exists office_role_id text;

alter table public.agent_action_proposals
  add column if not exists escalated_at timestamptz,
  add column if not exists escalation_outcome text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'agent_action_proposals_escalation_outcome_check') then
    alter table public.agent_action_proposals
      add constraint agent_action_proposals_escalation_outcome_check
      check (escalation_outcome is null or escalation_outcome in ('reminded', 'auto_failed'));
  end if;
end $$;

-- The sweep only ever looks at pending proposals that have not been escalated yet.
create index if not exists idx_agent_action_proposals_escalation_due
  on public.agent_action_proposals (created_at)
  where status = 'pending' and escalated_at is null;

comment on column public.agent_runs.office_role_id is 'Office agent role that hired this run, when it was started from the Virtual Office.';
comment on column public.agent_action_proposals.escalated_at is 'When the role escalation rule fired for this proposal. Set once; the sweep never escalates a proposal twice.';
