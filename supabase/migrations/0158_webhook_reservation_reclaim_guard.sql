-- Prevent stale webhook reservation reclamation while its original execution still exists.
-- The worker can repair this reservation by attaching the execution identified by
-- reservation_token. Replacing the token first would orphan that execution and
-- allow a duplicate delivery to be accepted.
CREATE OR REPLACE FUNCTION public.reserve_webhook_delivery(
  p_webhook_id text,
  p_idempotency_key text,
  p_execution_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  existing public.webhook_deliveries%rowtype;
BEGIN
  p_idempotency_key := trim(p_idempotency_key);
  IF length(p_idempotency_key) = 0 OR length(p_idempotency_key) > 200 THEN
    RAISE EXCEPTION 'invalid idempotency key';
  END IF;
  IF length(coalesce(p_execution_id, '')) = 0 THEN
    RAISE EXCEPTION 'execution id is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.webhooks WHERE id = p_webhook_id AND is_active = true) THEN
    RAISE EXCEPTION 'webhook not found';
  END IF;

  INSERT INTO public.webhook_deliveries(
    webhook_id, idempotency_key, execution_id, reservation_token, status, attached_at
  ) VALUES (
    p_webhook_id, p_idempotency_key, NULL, p_execution_id, 'pending', NULL
  )
  ON CONFLICT (webhook_id, idempotency_key) DO NOTHING;

  SELECT * INTO existing
  FROM public.webhook_deliveries
  WHERE webhook_id = p_webhook_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'webhook delivery reservation failed';
  END IF;

  IF existing.status IN ('queued', 'failed') THEN
    RETURN jsonb_build_object('reserved', false, 'execution_id', existing.execution_id, 'status', existing.status);
  END IF;

  IF existing.status = 'pending' AND existing.attached_at IS NULL
     AND existing.created_at < now() - interval '2 minutes' THEN
    -- A pending execution is deliberately not published until its reservation
    -- is attached and finalized. Preserve its token so the worker can repair it.
    -- A matching failed execution is safe to reclaim: it was marked failed
    -- before webhook queue publication after attachment failure.
    IF EXISTS (
      SELECT 1
      FROM public.executions e
      WHERE e.id = existing.reservation_token
        AND (
          e.status <> 'failed'
          OR e.source_webhook_id IS DISTINCT FROM p_webhook_id
        )
    ) THEN
      RETURN jsonb_build_object(
        'reserved', false,
        'execution_id', NULL,
        'status', existing.status,
        'recovery_pending', true
      );
    END IF;

    UPDATE public.webhook_deliveries
    SET execution_id = NULL,
        reservation_token = p_execution_id,
        status = 'pending',
        attached_at = NULL,
        created_at = now(),
        updated_at = now()
    WHERE webhook_id = p_webhook_id AND idempotency_key = p_idempotency_key;
    RETURN jsonb_build_object('reserved', true, 'execution_id', p_execution_id, 'status', 'pending', 'reclaimed', true);
  END IF;

  RETURN jsonb_build_object('reserved', false, 'execution_id', existing.execution_id, 'status', existing.status);
END;
$$;
