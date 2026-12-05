-- Bound public-join spam by limiting a queue to 500 active waiting entries.
-- join_queue serializes inserts by locking the parent queue row, so this
-- capacity check remains correct when guests join concurrently.
create or replace function public.enforce_waiting_queue_capacity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'waiting' and (
    select pg_catalog.count(*)
    from public.queue_entries as e
    where e.queue_id = new.queue_id
      and e.status = 'waiting'
  ) >= 500 then
    raise exception 'This queue is full. Please try again later.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_waiting_queue_capacity() from public, anon, authenticated;

create trigger queue_entries_enforce_waiting_capacity
before insert on public.queue_entries
for each row execute function public.enforce_waiting_queue_capacity();
