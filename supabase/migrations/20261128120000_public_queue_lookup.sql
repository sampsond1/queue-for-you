-- Read only the public details needed before a guest joins. Guest credentials,
-- organizer ids, and queue entries are intentionally not included.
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
    when v_queue.status = 'open' and v_queue.expires_at <= pg_catalog.now() then 'expired'
    else v_queue.status::text
  end;

  return jsonb_build_object(
    'ok', true,
    'title', v_queue.title,
    'status', v_status,
    'expires_at', v_queue.expires_at
  );
end;
$$;

revoke all on function public.get_public_queue(text) from public, anon, authenticated;
grant execute on function public.get_public_queue(text) to anon, authenticated;
