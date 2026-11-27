CREATE OR REPLACE FUNCTION public.increment_virtual_office_webhook_trigger(p_webhook_id text, p_org_id text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE changed integer;
BEGIN
  UPDATE public.virtual_office_webhooks
  SET trigger_count = trigger_count + 1, last_triggered_at = now()
  WHERE id = p_webhook_id AND org_id = p_org_id AND is_active = true;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.increment_virtual_office_webhook_trigger(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_virtual_office_webhook_trigger(text,text) TO service_role;
