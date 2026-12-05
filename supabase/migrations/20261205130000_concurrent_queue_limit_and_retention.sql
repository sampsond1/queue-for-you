-- Limit each organizer to three queues that are not yet ended. Queue rows are
-- locked per owner so concurrent inserts cannot bypass the limit.
create or replace function public.enforce_owner_active_queue_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active_count integer;
begin
  if new.status <> 'open' or new.expires_at <= pg_catalog.now() then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.owner_id::text, 0)
  );

  select pg_catalog.count(*)::integer into v_active_count
  from public.queues q
  where q.owner_id = new.owner_id
    and q.status = 'open'
    and q.expires_at > pg_catalog.now()
    and q.id <> new.id;

  if v_active_count >= 3 then
    raise exception 'An organizer can have at most three concurrent queues.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger queues_enforce_owner_active_limit
before insert or update of owner_id, status, expires_at on public.queues
for each row execute function public.enforce_owner_active_queue_limit();

revoke all on function public.enforce_owner_active_queue_limit() from public, anon, authenticated;

-- Remove ended queues after one day. Queue entries and related push/email data
-- cascade from queues. pg_cron runs cleanup once per hour.
create or replace function public.delete_old_ended_queues()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted bigint;
begin
  delete from public.queues q
  where (q.status <> 'open' and q.closed_at is not null
         and q.closed_at <= pg_catalog.now() - interval '24 hours')
     or (q.status = 'open'
         and q.expires_at <= pg_catalog.now() - interval '24 hours');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.delete_old_ended_queues() from public, anon, authenticated;
create extension if not exists pg_cron with schema extensions;
select cron.schedule(
  'delete-old-ended-queues',
  '17 * * * *',
  'select public.delete_old_ended_queues()'
);
