-- Office hand-off connections: an optional note a desk passes to the next desk along with its own answer.
-- Already applied to the laylaflow project; kept here so a fresh database gets it too.
alter table public.office_node_connections add column if not exists handoff_note text not null default '' check (length(handoff_note) <= 500);
