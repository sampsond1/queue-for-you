-- Allow queue owners to add a waiting guest when the guest cannot join online.
create or replace function public.organizer_add_guest(
  p_queue_id uuid,
  p_display_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_order_key numeric;
  v_entry_id uuid;
  v_name text := pg_catalog.btrim(p_display_name);
begin
  if v_name is null or pg_catalog.char_length(v_name) not between 1 and 80 then
    raise exception 'Guest name must be between 1 and 80 characters';
  end if;

  select q.owner_id into v_owner_id
  from public.queues q
  where q.id = p_queue_id
  for update;

  if not found or v_owner_id is distinct from (select auth.uid()) then
    raise exception 'Queue not found or not owned by user' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.queues q
    where q.id = p_queue_id and q.status = 'open'
      and q.starts_at <= pg_catalog.now() and q.expires_at > pg_catalog.now()
  ) then
    return jsonb_build_object('ok', false, 'code', 'queue_not_open');
  end if;

  select coalesce(pg_catalog.max(e.order_key), 0) + 1024 into v_order_key
  from public.queue_entries e
  where e.queue_id = p_queue_id and e.status = 'waiting';

  insert into public.queue_entries (queue_id, display_name, order_key, guest_token_hash)
  values (p_queue_id, v_name, v_order_key, extensions.digest(extensions.gen_random_bytes(32), 'sha256'))
  returning id into v_entry_id;

  return jsonb_build_object('ok', true, 'entry_id', v_entry_id, 'display_name', v_name);
end;
$$;

revoke all on function public.organizer_add_guest(uuid, text) from public, anon, authenticated;
grant execute on function public.organizer_add_guest(uuid, text) to authenticated;
