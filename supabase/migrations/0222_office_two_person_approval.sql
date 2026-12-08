-- 0222_office_two_person_approval.sql
-- An office can require two different owners or admins to approve before anything is sent. Off by default.

alter table public.office_approval_settings add column if not exists require_two_approvers boolean not null default false;
