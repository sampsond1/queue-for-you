-- Queue entry mutations are performed through owner-checked RPCs. These
-- functions serialize changes on the parent queue row so moves and advances
-- cannot race with one another or with guest joins/cancellations.

create or replace function public.organizer_advance_queue(p_queue_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_entry public.queue_entries%rowtype;
begin
  select q.owner_id into v_owner_id
  from public.queues as q
  where q.id = p_queue_id
  for update;

  if not found or v_owner_id is distinct from (select auth.uid()) then
    raise exception 'Queue not found or not owned by user' using errcode = '42501';
  end if;

  select e.* into v_entry
  from public.queue_entries as e
  where e.queue_id = p_queue_id and e.status = 'waiting'
  order by e.order_key, e.created_at, e.id
  limit 1
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'queue_empty');
  end if;

  update public.queue_entries
  set status = 'completed'
  where id = v_entry.id;

  return jsonb_build_object(
    'ok', true,
    'entry_id', v_entry.id,
    'display_name', v_entry.display_name
  );
end;
$$;

create or replace function public.organizer_remove_entry(
  p_queue_id uuid,
  p_entry_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_entry_status public.queue_entry_status;
begin
  select q.owner_id into v_owner_id
  from public.queues as q
  where q.id = p_queue_id
  for update;

  if not found or v_owner_id is distinct from (select auth.uid()) then
    raise exception 'Queue not found or not owned by user' using errcode = '42501';
  end if;

  update public.queue_entries as e
  set status = 'removed'
  where e.id = p_entry_id
    and e.queue_id = p_queue_id
    and e.status = 'waiting'
  returning e.status into v_entry_status;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_waiting');
  end if;

  return jsonb_build_object('ok', true, 'status', v_entry_status);
end;
$$;

create or replace function public.organizer_move_entry(
  p_queue_id uuid,
  p_entry_id uuid,
  p_new_position integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_current_key numeric;
  v_previous_key numeric;
  v_next_key numeric;
  v_new_key numeric;
  v_count integer;
begin
  select q.owner_id into v_owner_id
  from public.queues as q
  where q.id = p_queue_id
  for update;

  if not found or v_owner_id is distinct from (select auth.uid()) then
    raise exception 'Queue not found or not owned by user' using errcode = '42501';
  end if;

  select e.order_key into v_current_key
  from public.queue_entries as e
  where e.id = p_entry_id
    and e.queue_id = p_queue_id
    and e.status = 'waiting'
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_waiting');
  end if;

  select pg_catalog.count(*)::integer into v_count
  from public.queue_entries as e
  where e.queue_id = p_queue_id
    and e.status = 'waiting'
    and e.id <> p_entry_id;

  if p_new_position is null or p_new_position < 1 or p_new_position > v_count + 1 then
    raise exception 'Position is outside the waiting queue' using errcode = '22023';
  end if;

  -- The position is 1-based. Neighbors are selected after excluding the
  -- moving entry, so moving up and moving down use the same calculation.
  if p_new_position > 1 then
    select e.order_key into v_previous_key
    from public.queue_entries as e
    where e.queue_id = p_queue_id
      and e.status = 'waiting'
      and e.id <> p_entry_id
    order by e.order_key, e.created_at, e.id
    offset (p_new_position - 2)
    limit 1;
  end if;

  if p_new_position <= v_count then
    select e.order_key into v_next_key
    from public.queue_entries as e
    where e.queue_id = p_queue_id
      and e.status = 'waiting'
      and e.id <> p_entry_id
    order by e.order_key, e.created_at, e.id
    offset (p_new_position - 1)
    limit 1;
  end if;

  if v_previous_key is null then
    v_new_key := v_next_key - 1024;
  elsif v_next_key is null then
    v_new_key := v_previous_key + 1024;
  else
    v_new_key := v_previous_key + ((v_next_key - v_previous_key) / 2);
  end if;

  -- Repeated insertions can occupy a midpoint, and finite NUMERIC precision
  -- can eventually round a new midpoint onto a neighbor. Re-space the waiting
  -- entries (preserving their current order) if the candidate key is occupied.
  if exists (
    select 1
    from public.queue_entries as e
    where e.queue_id = p_queue_id
      and e.status = 'waiting'
      and e.id <> p_entry_id
      and e.order_key = v_new_key
  ) then
    with ranked as (
      select e.id,
             pg_catalog.row_number() over (order by e.order_key, e.created_at, e.id) as ordinal
      from public.queue_entries as e
      where e.queue_id = p_queue_id
        and e.status = 'waiting'
        and e.id <> p_entry_id
    )
    update public.queue_entries as e
    set order_key = ranked.ordinal * 1024
    from ranked
    where e.id = ranked.id;

    v_previous_key := null;
    v_next_key := null;

    if p_new_position > 1 then
      select e.order_key into v_previous_key
      from public.queue_entries as e
      where e.queue_id = p_queue_id
        and e.status = 'waiting'
        and e.id <> p_entry_id
      order by e.order_key, e.created_at, e.id
      offset (p_new_position - 2)
      limit 1;
    end if;

    if p_new_position <= v_count then
      select e.order_key into v_next_key
      from public.queue_entries as e
      where e.queue_id = p_queue_id
        and e.status = 'waiting'
        and e.id <> p_entry_id
      order by e.order_key, e.created_at, e.id
      offset (p_new_position - 1)
      limit 1;
    end if;

    if v_previous_key is null then
      v_new_key := v_next_key - 1024;
    elsif v_next_key is null then
      v_new_key := v_previous_key + 1024;
    else
      v_new_key := v_previous_key + ((v_next_key - v_previous_key) / 2);
    end if;
  end if;

  update public.queue_entries
  set order_key = v_new_key
  where id = p_entry_id;

  return jsonb_build_object('ok', true, 'position', p_new_position);
end;
$$;

revoke all on function public.organizer_advance_queue(uuid) from public, anon, authenticated;
revoke all on function public.organizer_remove_entry(uuid, uuid) from public, anon, authenticated;
revoke all on function public.organizer_move_entry(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.organizer_advance_queue(uuid) to authenticated;
grant execute on function public.organizer_remove_entry(uuid, uuid) to authenticated;
grant execute on function public.organizer_move_entry(uuid, uuid, integer) to authenticated;
