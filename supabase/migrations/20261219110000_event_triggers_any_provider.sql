-- The event-trigger table was created (0113) allowing only gmail, google_sheets and github. The app has since gained
-- dozens of polling providers, and the allowed list lives in code (src/services/event-triggers/types.ts), where every
-- save is validated. Keeping the old list in the database would reject every other provider when a workflow is saved.
-- Replace it with a shape check so a new provider needs no migration.
--
-- Rollback: re-add the two checks from 0113 (only valid while no row uses another provider).

alter table workflow_event_triggers drop constraint if exists workflow_event_triggers_integration_check;
alter table workflow_event_triggers drop constraint if exists workflow_event_triggers_event_check;

alter table workflow_event_triggers
  add constraint workflow_event_triggers_integration_check check (integration ~ '^[a-z][a-z0-9_]{0,63}$');
alter table workflow_event_triggers
  add constraint workflow_event_triggers_event_check check (event ~ '^[a-z][a-z0-9_]{0,63}$');
