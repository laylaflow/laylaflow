-- 0184_office_agent_role_hierarchy.sql
-- Give every AI employee an optional department and reporting manager.
-- The trigger serializes hierarchy writes per organization and rejects cycles,
-- cross-tenant references, archived departments and inactive managers.

ALTER TABLE public.office_agent_roles
  ADD COLUMN IF NOT EXISTS department_id text,
  ADD COLUMN IF NOT EXISTS manager_role_id text;

CREATE UNIQUE INDEX IF NOT EXISTS office_agent_roles_org_id_id_uq
  ON public.office_agent_roles (org_id, id);

DO $role_hierarchy_constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_agent_roles_department_fk') THEN
    ALTER TABLE public.office_agent_roles
      ADD CONSTRAINT office_agent_roles_department_fk
      FOREIGN KEY (org_id, department_id)
      REFERENCES public.virtual_office_departments (org_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_agent_roles_manager_fk') THEN
    ALTER TABLE public.office_agent_roles
      ADD CONSTRAINT office_agent_roles_manager_fk
      FOREIGN KEY (org_id, manager_role_id)
      REFERENCES public.office_agent_roles (org_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_agent_roles_no_self_manager') THEN
    ALTER TABLE public.office_agent_roles
      ADD CONSTRAINT office_agent_roles_no_self_manager
      CHECK (manager_role_id IS NULL OR manager_role_id <> id);
  END IF;
END $role_hierarchy_constraints$;

CREATE INDEX IF NOT EXISTS office_agent_roles_manager_idx
  ON public.office_agent_roles (org_id, manager_role_id)
  WHERE manager_role_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS office_agent_roles_department_idx
  ON public.office_agent_roles (org_id, department_id)
  WHERE department_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.validate_office_agent_role_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cycle boolean := false;
BEGIN
  -- Prevent two concurrent edits from independently creating A -> B -> A.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.org_id, 0));

  IF NEW.department_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.virtual_office_departments
    WHERE org_id = NEW.org_id AND id = NEW.department_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'OFFICE_ROLE_DEPARTMENT_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;

  IF NEW.manager_role_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.office_agent_roles
      WHERE org_id = NEW.org_id AND id = NEW.manager_role_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'OFFICE_ROLE_MANAGER_UNAVAILABLE' USING ERRCODE = '23514';
    END IF;

    WITH RECURSIVE manager_chain(id, manager_role_id, visited) AS (
      SELECT role.id, role.manager_role_id, ARRAY[role.id]
      FROM public.office_agent_roles AS role
      WHERE role.org_id = NEW.org_id AND role.id = NEW.manager_role_id
      UNION ALL
      SELECT parent.id, parent.manager_role_id, chain.visited || parent.id
      FROM public.office_agent_roles AS parent
      JOIN manager_chain AS chain
        ON parent.org_id = NEW.org_id AND parent.id = chain.manager_role_id
      WHERE NOT parent.id = ANY(chain.visited)
    )
    SELECT EXISTS (SELECT 1 FROM manager_chain WHERE id = NEW.id) INTO v_cycle;

    IF v_cycle THEN
      RAISE EXCEPTION 'OFFICE_ROLE_HIERARCHY_CYCLE' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status = 'active' AND NEW.status = 'disabled'
    AND EXISTS (
      SELECT 1 FROM public.office_agent_roles
      WHERE org_id = NEW.org_id AND manager_role_id = NEW.id AND status = 'active'
    ) THEN
    RAISE EXCEPTION 'OFFICE_ROLE_HAS_ACTIVE_REPORTS' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS office_agent_roles_hierarchy_guard ON public.office_agent_roles;
CREATE TRIGGER office_agent_roles_hierarchy_guard
  BEFORE INSERT OR UPDATE OF department_id, manager_role_id, status
  ON public.office_agent_roles
  FOR EACH ROW EXECUTE FUNCTION public.validate_office_agent_role_hierarchy();

COMMENT ON COLUMN public.office_agent_roles.department_id IS
  'Optional active Virtual Office department for this AI employee.';
COMMENT ON COLUMN public.office_agent_roles.manager_role_id IS
  'Optional AI employee manager in the same organization; the hierarchy guard prevents cycles.';

CREATE OR REPLACE FUNCTION public.prevent_archiving_department_with_ai_roles()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.org_id, 0));
  IF OLD.status = 'active' AND NEW.status = 'archived' AND EXISTS (
    SELECT 1 FROM public.office_agent_roles
    WHERE org_id = NEW.org_id AND department_id = NEW.id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'OFFICE_DEPARTMENT_HAS_ACTIVE_AI_EMPLOYEES' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS virtual_office_department_ai_role_guard ON public.virtual_office_departments;
CREATE TRIGGER virtual_office_department_ai_role_guard
  BEFORE UPDATE OF status ON public.virtual_office_departments
  FOR EACH ROW EXECUTE FUNCTION public.prevent_archiving_department_with_ai_roles();
