-- Git Sync: optional "save to GitHub when a workflow is published". Off by default so no
-- existing connection starts committing on its own.
alter table git_sync_connections
  add column if not exists auto_export_on_publish boolean not null default false;
