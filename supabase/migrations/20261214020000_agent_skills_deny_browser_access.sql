-- Keep browser-facing roles explicitly denied even if table grants change later.
-- The application uses the server-side service role after checking the caller's
-- live organization membership; service_role bypasses RLS as intended.
drop policy if exists agent_skills_deny_browser_access on public.agent_skills;
create policy agent_skills_deny_browser_access
  on public.agent_skills
  for all
  to anon, authenticated
  using (false)
  with check (false);
