-- A downgrade to Free never deletes workflows. Workflows switched off because the plan no longer
-- allows them are marked here so they can be switched back on after an upgrade.
alter table workflows add column if not exists paused_by_plan boolean not null default false;
