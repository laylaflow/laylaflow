-- Bind each Virtual Office webhook endpoint to exactly one Webhook Trigger node.
ALTER TABLE public.virtual_office_webhooks
  ADD COLUMN IF NOT EXISTS node_id text;

-- Existing endpoints are bound deterministically to the first webhook trigger.
-- If a legacy workflow has none, leave the endpoint disabled and unbound.
UPDATE public.virtual_office_webhooks AS endpoint
SET node_id = (
  SELECT node->>'id'
  FROM public.virtual_office_workflows AS workflow
  CROSS JOIN LATERAL jsonb_array_elements(workflow.definition->'nodes') WITH ORDINALITY AS items(node, ordinal)
  WHERE workflow.id = endpoint.workflow_id
    AND workflow.org_id = endpoint.org_id
    AND node->>'type' = 'webhook_trigger'
  ORDER BY ordinal
  LIMIT 1
)
WHERE endpoint.node_id IS NULL;

UPDATE public.virtual_office_webhooks
SET is_active = false
WHERE node_id IS NULL;

CREATE INDEX IF NOT EXISTS virtual_office_webhooks_org_workflow_node_idx
  ON public.virtual_office_webhooks (org_id, workflow_id, node_id, created_at DESC);
