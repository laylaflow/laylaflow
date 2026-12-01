-- Every office used to get the same intake address (/api/webhooks/office/intake), so a request could not
-- say which organization it was for. Give each existing webhook trigger its own private address.
update public.office_workflow_nodes
set config = jsonb_set(
  config,
  '{endpointPath}',
  to_jsonb('/api/webhooks/office/intake/' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
)
where type = 'trigger_webhook'
  and coalesce(nullif(rtrim(config->>'endpointPath', '/'), ''), '/api/webhooks/office/intake') = '/api/webhooks/office/intake';
