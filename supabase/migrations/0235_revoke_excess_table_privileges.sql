-- Tenant isolation: five tables granted anon and authenticated every table
-- privilege, including TRUNCATE, TRIGGER and REFERENCES. Row level security
-- does not govern those three, so a leaked anon key could empty a table.
--
-- Kept on purpose: signed-in members keep SELECT/INSERT/UPDATE/DELETE, still
-- limited by the existing row policies. anon keeps SELECT on
-- marketplace_listings only (policy limits it to published rows).
--
-- Rollback (restores the old, too wide state):
--   grant all on public.marketplace_listings, public.node_comments,
--     public.workflow_governance_policies, public.workflow_iterator_items,
--     public.workflow_iterator_runs to anon, authenticated;

revoke truncate, trigger, references on
  public.marketplace_listings,
  public.node_comments,
  public.workflow_governance_policies,
  public.workflow_iterator_items,
  public.workflow_iterator_runs
from anon, authenticated;

revoke all on
  public.node_comments,
  public.workflow_governance_policies,
  public.workflow_iterator_items,
  public.workflow_iterator_runs
from anon;

revoke insert, update, delete on public.marketplace_listings from anon;
