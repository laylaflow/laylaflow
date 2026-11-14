-- Remove the three public templates seeded by 0027. They repeat built-in templates that
-- now ship with the app (starter and premium catalogs). Matches only the untouched seeds:
-- public, no owning organization, no author, same names. Workflows already created from
-- them are copies and are not affected. Templates teams saved themselves are never touched.
delete from public.workflow_templates
where org_id is null
  and created_by is null
  and is_public = true
  and name in ('Lead Intake & Qualification', 'Customer Support Triage', 'Daily Operations Digest');
