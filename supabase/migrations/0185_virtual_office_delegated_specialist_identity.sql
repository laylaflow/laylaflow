-- 0185_virtual_office_delegated_specialist_identity.sql
-- Record which configured office employee owns each delegated child run.
-- This is metadata only; execution state remains in the durable orchestration engine.

ALTER TABLE public.agent_delegation_runs
  ADD COLUMN IF NOT EXISTS office_role_id text;

DO $office_role_identity_fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_delegation_runs_office_role_fk') THEN
    ALTER TABLE public.agent_delegation_runs
      ADD CONSTRAINT agent_delegation_runs_office_role_fk
      FOREIGN KEY (office_role_id)
      REFERENCES public.office_agent_roles (id)
      ON DELETE SET NULL;
  END IF;
END $office_role_identity_fk$;

CREATE INDEX IF NOT EXISTS agent_delegation_runs_office_role_idx
  ON public.agent_delegation_runs (org_id, office_role_id)
  WHERE office_role_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_agent_delegation_office_role_org()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.office_role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.office_agent_roles
    WHERE id = NEW.office_role_id AND org_id = NEW.org_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'AGENT_DELEGATION_OFFICE_ROLE_UNAVAILABLE' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_delegation_office_role_org_guard ON public.agent_delegation_runs;
CREATE TRIGGER agent_delegation_office_role_org_guard
  BEFORE INSERT OR UPDATE OF office_role_id, org_id
  ON public.agent_delegation_runs
  FOR EACH ROW EXECUTE FUNCTION public.validate_agent_delegation_office_role_org();

COMMENT ON COLUMN public.agent_delegation_runs.office_role_id IS
  'Optional active Virtual Office specialist role selected for this delegated child run.';
