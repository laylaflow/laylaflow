-- Desk inbox, part 2: a note can also come from another desk along a connection. The sender is the desk's code.
-- Rollback: alter table public.office_desk_messages drop column if exists from_desk_code;

alter table public.office_desk_messages
  add column if not exists from_desk_code text check (from_desk_code is null or from_desk_code ~ '^DESK-[0-9]{2,4}$');
