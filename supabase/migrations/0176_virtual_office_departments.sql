-- Durable departments for the independent Virtual Office.
-- Human desks are explicitly assigned; AI desks inherit the launching
-- member's department when their workstation is provisioned.
CREATE TABLE IF NOT EXISTS public.virtual_office_departments (
  id text PRIMARY KEY DEFAULT ('vdept-' || replace(gen_random_uuid()::text, '-', '')),
  org_id text NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  color text NOT NULL DEFAULT '#8b5cf6' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 10000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS virtual_office_departments_active_name_idx
  ON public.virtual_office_departments (org_id, lower(name))
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS virtual_office_departments_org_sort_idx
  ON public.virtual_office_departments (org_id, status, sort_order, name);

ALTER TABLE public.virtual_office_desks
  ADD COLUMN IF NOT EXISTS department_id text;
ALTER TABLE public.virtual_office_agent_desks
  ADD COLUMN IF NOT EXISTS department_id text;

DO $dept_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'virtual_office_desks_department_fk'
  ) THEN
    ALTER TABLE public.virtual_office_desks
      ADD CONSTRAINT virtual_office_desks_department_fk
      FOREIGN KEY (org_id, department_id)
      REFERENCES public.virtual_office_departments(org_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'virtual_office_agent_desks_department_fk'
  ) THEN
    ALTER TABLE public.virtual_office_agent_desks
      ADD CONSTRAINT virtual_office_agent_desks_department_fk
      FOREIGN KEY (org_id, department_id)
      REFERENCES public.virtual_office_departments(org_id, id) ON DELETE RESTRICT;
  END IF;
END $dept_constraints$;

CREATE INDEX IF NOT EXISTS virtual_office_desks_department_idx
  ON public.virtual_office_desks (org_id, department_id);
CREATE INDEX IF NOT EXISTS virtual_office_agent_desks_department_idx
  ON public.virtual_office_agent_desks (org_id, department_id);

CREATE OR REPLACE FUNCTION public.touch_virtual_office_department_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS virtual_office_departments_set_updated_at ON public.virtual_office_departments;
CREATE TRIGGER virtual_office_departments_set_updated_at
  BEFORE UPDATE ON public.virtual_office_departments
  FOR EACH ROW EXECUTE FUNCTION public.touch_virtual_office_department_updated_at();

-- Keep existing agent desks aligned when a human workstation changes department.
CREATE OR REPLACE FUNCTION public.sync_virtual_office_agent_department()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.department_id IS NULL THEN
      SELECT human.department_id INTO NEW.department_id
      FROM public.virtual_office_desks AS human
      WHERE human.office_id = NEW.office_id
        AND human.member_id = NEW.member_id
        AND human.org_id = NEW.org_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.department_id IS DISTINCT FROM OLD.department_id THEN
    UPDATE public.virtual_office_agent_desks
    SET department_id = NEW.department_id
    WHERE office_id = NEW.office_id
      AND org_id = NEW.org_id
      AND member_id = NEW.member_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS virtual_office_agent_inherit_department ON public.virtual_office_agent_desks;
CREATE TRIGGER virtual_office_agent_inherit_department
  BEFORE INSERT ON public.virtual_office_agent_desks
  FOR EACH ROW EXECUTE FUNCTION public.sync_virtual_office_agent_department();

DROP TRIGGER IF EXISTS virtual_office_human_department_sync ON public.virtual_office_desks;
CREATE TRIGGER virtual_office_human_department_sync
  AFTER UPDATE OF department_id ON public.virtual_office_desks
  FOR EACH ROW EXECUTE FUNCTION public.sync_virtual_office_agent_department();

-- Existing AI workstations inherit the current department of their launcher.
UPDATE public.virtual_office_agent_desks AS agent
SET department_id = human.department_id
FROM public.virtual_office_desks AS human
WHERE agent.office_id = human.office_id
  AND agent.org_id = human.org_id
  AND agent.member_id = human.member_id
  AND agent.department_id IS NULL
  AND human.department_id IS NOT NULL;

ALTER TABLE public.virtual_office_departments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.virtual_office_departments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.virtual_office_departments TO service_role;

CREATE OR REPLACE FUNCTION public.update_virtual_office_desk_department(
  p_org_id text,
  p_desk_id text,
  p_expected_revision integer,
  p_department_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_desk public.virtual_office_desks%rowtype;
BEGIN
  IF p_expected_revision IS NULL OR p_expected_revision < 1 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_desk
  FROM public.virtual_office_desks
  WHERE id = p_desk_id AND org_id = p_org_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'DESK_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_desk.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'DESK_CHANGED' USING ERRCODE = '40001';
  END IF;

  IF p_department_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.virtual_office_departments
    WHERE id = p_department_id AND org_id = p_org_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'DEPARTMENT_NOT_AVAILABLE' USING ERRCODE = '42501';
  END IF;

  UPDATE public.virtual_office_desks
  SET department_id = p_department_id,
      revision = revision + 1
  WHERE id = p_desk_id AND org_id = p_org_id
  RETURNING * INTO v_desk;

  RETURN jsonb_build_object(
    'id', v_desk.id,
    'departmentId', v_desk.department_id,
    'revision', v_desk.revision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_virtual_office_desk_department(text,text,integer,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_virtual_office_desk_department(text,text,integer,text)
  TO service_role;

COMMENT ON TABLE public.virtual_office_departments IS
  'Tenant-scoped departments for the independent Virtual Office floor. Human desks own department assignment and AI desks inherit from the launching human desk.';
