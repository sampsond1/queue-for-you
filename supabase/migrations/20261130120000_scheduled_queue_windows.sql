-- Queues may be scheduled for a future start, with a maximum 24-hour window.
alter table public.queues add column starts_at timestamptz;

update public.queues set starts_at = created_at;

alter table public.queues
  alter column starts_at set default now(),
  alter column starts_at set not null,
  add constraint queues_expiry_after_start check (expires_at > starts_at),
  add constraint queues_window_max_24_hours check (expires_at <= starts_at + interval '24 hours');

create or replace function public.get_public_queue(p_public_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_queue public.queues%rowtype;
  v_status text;
begin
  if p_public_id is null or char_length(p_public_id) <> 32 then
    return jsonb_build_object('ok', false, 'code', 'queue_unavailable');
  end if;

  select q.* into v_queue
  from public.queues as q
  where q.public_id = p_public_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'queue_unavailable');
  end if;

  v_status := case
    when v_queue.status <> 'open' then v_queue.status::text
    when v_queue.expires_at <= pg_catalog.now() then 'expired'
    when v_queue.starts_at > pg_catalog.now() then 'scheduled'
    else 'open'
  end;

  return jsonb_build_object(
    'ok', true,
    'title', v_queue.title,
    'status', v_status,
    'starts_at', v_queue.starts_at,
    'expires_at', v_queue.expires_at
  );
end;
$$;

create or replace function public.join_queue(
  p_public_id text,
  p_display_name text,
  p_guest_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_queue public.queues%rowtype;
  v_token_hash bytea;
  v_entry public.queue_entries%rowtype;
  v_position integer;
begin
  if p_public_id is null or p_display_name is null
     or char_length(btrim(p_display_name)) not between 1 and 80
     or p_guest_token is null or char_length(p_guest_token) not between 32 and 256 then
    raise exception 'Invalid join request' using errcode = '22023';
  end if;

  select q.* into v_queue
  from public.queues as q
  where q.public_id = p_public_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'queue_unavailable');
  end if;

  if v_queue.status <> 'open' or v_queue.expires_at <= pg_catalog.now() then
    if v_queue.status = 'open' and v_queue.expires_at <= pg_catalog.now() then
      update public.queues set status = 'expired', closed_at = pg_catalog.now()
      where id = v_queue.id;
    end if;
    return jsonb_build_object('ok', false, 'code', 'queue_unavailable');
  end if;

  if v_queue.starts_at > pg_catalog.now() then
    return jsonb_build_object('ok', false, 'code', 'queue_not_started');
  end if;

  v_token_hash := extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');

  select e.* into v_entry
  from public.queue_entries as e
  where e.queue_id = v_queue.id and e.guest_token_hash = v_token_hash;

  if not found then
    insert into public.queue_entries (
      queue_id, display_name, order_key, guest_token_hash
    ) values (
      v_queue.id,
      btrim(p_display_name),
      coalesce((
        select max(e.order_key) from public.queue_entries as e
        where e.queue_id = v_queue.id and e.status = 'waiting'
      ), 0) + 1024,
      v_token_hash
    ) returning * into v_entry;
  end if;

  if v_entry.status = 'waiting' then
    select pg_catalog.count(*)::integer into v_position
    from public.queue_entries as e
    where e.queue_id = v_queue.id
      and e.status = 'waiting'
      and (e.order_key, e.created_at, e.id)
        <= (v_entry.order_key, v_entry.created_at, v_entry.id);
  end if;

  return jsonb_build_object(
    'ok', true,
    'queue_title', v_queue.title,
    'entry_id', v_entry.id,
    'display_name', v_entry.display_name,
    'status', v_entry.status,
    'position', v_position
  );
end;
$$;

create or replace function public.get_guest_entry(
  p_public_id text,
  p_guest_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_queue public.queues%rowtype;
  v_entry public.queue_entries%rowtype;
  v_token_hash bytea;
  v_position integer;
begin
  if p_public_id is null or p_guest_token is null
     or char_length(p_guest_token) not between 32 and 256 then
    raise exception 'Invalid guest lookup' using errcode = '22023';
  end if;

  select q.* into v_queue
  from public.queues as q
  where q.public_id = p_public_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_found');
  end if;

  v_token_hash := extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');
  select e.* into v_entry
  from public.queue_entries as e
  where e.queue_id = v_queue.id and e.guest_token_hash = v_token_hash;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_found');
  end if;

  if v_entry.status = 'waiting' then
    select pg_catalog.count(*)::integer into v_position
    from public.queue_entries as e
    where e.queue_id = v_queue.id
      and e.status = 'waiting'
      and (e.order_key, e.created_at, e.id)
        <= (v_entry.order_key, v_entry.created_at, v_entry.id);
  end if;

  return jsonb_build_object(
    'ok', true,
    'queue_title', v_queue.title,
    'queue_status', case
      when v_queue.status <> 'open' then v_queue.status::text
      when v_queue.expires_at <= pg_catalog.now() then 'expired'
      when v_queue.starts_at > pg_catalog.now() then 'scheduled'
      else 'open'
    end,
    'starts_at', v_queue.starts_at,
    'expires_at', v_queue.expires_at,
    'entry_id', v_entry.id,
    'display_name', v_entry.display_name,
    'status', v_entry.status,
    'position', v_position
  );
end;
$$;

revoke all on function public.get_public_queue(text) from public, anon, authenticated;
revoke all on function public.join_queue(text, text, text) from public, anon, authenticated;
revoke all on function public.get_guest_entry(text, text) from public, anon, authenticated;
grant execute on function public.get_public_queue(text) to anon, authenticated;
grant execute on function public.join_queue(text, text, text) to anon, authenticated;
grant execute on function public.get_guest_entry(text, text) to anon, authenticated;
