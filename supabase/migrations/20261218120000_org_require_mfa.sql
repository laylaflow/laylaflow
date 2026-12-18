-- Organization-wide two-factor enforcement (the org-level counterpart of the personal rule in
-- lib/mfa.ts: a person with a verified authenticator factor needs an aal2 token for API calls).
-- When an organization sets require_mfa, a member whose account has NO verified factor is
-- blocked from the organization's API with MFA_ENROLLMENT_REQUIRED until they enroll, so an
-- unenrolled password alone can never act for the organization. Owners and admins flip the
-- flag in organization settings; the API refuses to enable it while the acting person has no
-- verified factor, so the person who turns it on can always still sign in.
-- Rollback: alter table public.organizations drop column require_mfa;

alter table public.organizations
  add column if not exists require_mfa boolean not null default false;

comment on column public.organizations.require_mfa is
  'When true, every member must prove an authenticator-app factor (aal2) or, if enrolled, complete the second step; a member with no verified factor is blocked until they enroll.';
