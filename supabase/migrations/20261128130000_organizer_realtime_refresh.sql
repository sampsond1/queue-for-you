-- Organizer subscriptions listen only to their own queue rows. Bump the
-- harmless revision field after entry changes so the owner gets a safe signal
-- to reload entries without broadcasting queue_entries (which contains a
-- private guest-token verifier).
alter table public.queues
  add column realtime_revision bigint not null default 0;

create or replace function public.bump_queue_revision_after_entry_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    update public.queues
    set realtime_revision = realtime_revision + 1
    where id = new.queue_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.queues
    set realtime_revision = realtime_revision + 1
    where id = old.queue_id;
    return old;
  else
    update public.queues
    set realtime_revision = realtime_revision + 1
    where id = new.queue_id;
    if old.queue_id is distinct from new.queue_id then
      update public.queues
      set realtime_revision = realtime_revision + 1
      where id = old.queue_id;
    end if;
    return new;
  end if;
end;
$$;

revoke all on function public.bump_queue_revision_after_entry_change() from public, anon, authenticated;

create trigger queue_entries_bump_queue_revision
after insert or update or delete on public.queue_entries
for each row execute function public.bump_queue_revision_after_entry_change();

-- Add only the queue table to the changes publication. Queue entry rows
-- themselves are not published, so the private guest-token verifier cannot
-- appear in Realtime payloads.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime for table public.queues;
  elsif not exists (
    select 1
    from pg_catalog.pg_publication as p
    where p.pubname = 'supabase_realtime' and p.puballtables
  ) and not exists (
    select 1
    from pg_catalog.pg_publication_tables as pt
    where pt.pubname = 'supabase_realtime'
      and pt.schemaname = 'public'
      and pt.tablename = 'queues'
  ) then
    alter publication supabase_realtime add table public.queues;
  end if;
end;
$$;
