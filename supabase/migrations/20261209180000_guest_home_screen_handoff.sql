-- One-time, short-lived access codes transfer a guest's queue access from
-- Safari storage into the separate Home Screen app storage on iOS.
create table public.guest_handoffs (
  code_hash bytea primary key,
  entry_id uuid not null references public.queue_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);

create unique index guest_handoffs_entry_id_idx on public.guest_handoffs(entry_id);
alter table public.guest_handoffs enable row level security;
revoke all on public.guest_handoffs from public, anon, authenticated;

create or replace function public.create_guest_handoff(
  p_public_id text,
  p_guest_token text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_entry_id uuid;
  v_code text;
begin
  if p_guest_token is null or char_length(p_guest_token) not between 32 and 256 then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select e.id into v_entry_id
  from public.queue_entries e
  join public.queues q on q.id = e.queue_id
  where q.public_id = p_public_id
    and e.status = 'waiting'
    and e.guest_token_hash = extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');

  if not found then return jsonb_build_object('ok', false, 'code', 'entry_not_waiting'); end if;

  delete from public.guest_handoffs where entry_id = v_entry_id or expires_at <= now();
  v_code := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.guest_handoffs(code_hash, entry_id, expires_at)
  values (
    extensions.digest(pg_catalog.convert_to(v_code, 'UTF8'), 'sha256'),
    v_entry_id,
    now() + interval '15 minutes'
  )
  on conflict (entry_id) do update
  set code_hash = excluded.code_hash, created_at = now(), expires_at = excluded.expires_at;

  return jsonb_build_object('ok', true, 'code', v_code);
end;
$$;

create or replace function public.consume_guest_handoff(
  p_code text,
  p_new_guest_token text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_handoff public.guest_handoffs%rowtype;
  v_entry_queue_id uuid;
begin
  if p_code is null or p_code !~ '^[a-f0-9]{48}$'
    or p_new_guest_token is null or char_length(p_new_guest_token) not between 32 and 256 then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select * into v_handoff
  from public.guest_handoffs
  where code_hash = extensions.digest(pg_catalog.convert_to(p_code, 'UTF8'), 'sha256')
    and expires_at > now()
  for update;

  if not found then return jsonb_build_object('ok', false, 'code', 'handoff_expired'); end if;

  update public.queue_entries
  set guest_token_hash = extensions.digest(pg_catalog.convert_to(p_new_guest_token, 'UTF8'), 'sha256')
  where id = v_handoff.entry_id and status = 'waiting'
  returning queue_id into v_entry_queue_id;

  delete from public.guest_handoffs where code_hash = v_handoff.code_hash;
  if v_entry_queue_id is null then return jsonb_build_object('ok', false, 'code', 'entry_not_waiting'); end if;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.create_guest_handoff(text, text) from public, anon, authenticated;
revoke all on function public.consume_guest_handoff(text, text) from public, anon, authenticated;
grant execute on function public.create_guest_handoff(text, text) to anon, authenticated;
grant execute on function public.consume_guest_handoff(text, text) to anon, authenticated;
