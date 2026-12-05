-- Core private queue data. Guests will access only narrowly scoped RPC
-- functions added with the guest workflow; they do not read these tables.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create type public.queue_status as enum ('open', 'closed', 'expired');
create type public.queue_entry_status as enum (
  'waiting',
  'completed',
  'cancelled',
  'removed'
);

create table public.queues (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique
    default encode(extensions.gen_random_bytes(16), 'hex'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  status public.queue_status not null default 'open',
  guest_visibility text not null default 'position_only'
    check (guest_visibility in ('position_only', 'names')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  closed_at timestamptz,
  check (expires_at > created_at)
);

create index queues_owner_created_idx
  on public.queues (owner_id, created_at desc);

create table public.queue_entries (
  id uuid primary key default gen_random_uuid(),
  queue_id uuid not null references public.queues(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  status public.queue_entry_status not null default 'waiting',
  -- Ordering keys are serialized by queue-scoped database functions. Position
  -- is calculated from the ordered active entries rather than stored here.
  order_key numeric not null,
  guest_token_hash bytea not null,
  created_at timestamptz not null default now(),
  unique (queue_id, guest_token_hash)
);

create index queue_entries_order_idx
  on public.queue_entries (queue_id, order_key, created_at, id)
  where status = 'waiting';

alter table public.queues enable row level security;
alter table public.queue_entries enable row level security;

revoke all on public.queues from anon, authenticated;
revoke all on public.queue_entries from anon, authenticated;
grant select, insert, update, delete on public.queues to authenticated;
-- The credential verifier is intentionally withheld from browser queries.
grant select (id, queue_id, display_name, status, order_key, created_at)
  on public.queue_entries to authenticated;

create policy "Owners can read their queues"
  on public.queues for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners can create their queues"
  on public.queues for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "Owners can update their queues"
  on public.queues for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "Owners can delete their queues"
  on public.queues for delete to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners can read entries in their queues"
  on public.queue_entries for select to authenticated
  using (
    exists (
      select 1
      from public.queues q
      where q.id = queue_id
        and q.owner_id = (select auth.uid())
    )
  );

-- No direct guest policies are defined. Do not grant anon direct table access;
-- guest join, status, position, and cancellation will use scoped RPC functions.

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
  for update; --Locks the row so that no other joins can use it at the same time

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

  v_token_hash := extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');

  -- Retrying a join with the same browser token is idempotent.
  select e.* into v_entry
  from public.queue_entries as e
  where e.queue_id = v_queue.id and e.guest_token_hash = v_token_hash;

  if not found then
    insert into public.queue_entries (
      queue_id, display_name, order_key, guest_token_hash
    ) values (
      v_queue.id,
      btrim(p_display_name),
      coalesce(( --Take the highest order (or 0 if the highest order is NULL) and add 1024 to get the next order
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
      when v_queue.status = 'open' and v_queue.expires_at <= pg_catalog.now() then 'expired'
      else v_queue.status::text
    end,
    'expires_at', v_queue.expires_at,
    'entry_id', v_entry.id,
    'display_name', v_entry.display_name,
    'status', v_entry.status,
    'position', v_position
  );
end;
$$;

create or replace function public.cancel_guest_entry(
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
begin
  if p_public_id is null or p_guest_token is null
     or char_length(p_guest_token) not between 32 and 256 then
    raise exception 'Invalid guest cancellation' using errcode = '22023';
  end if;

  -- Serialize cancellation with joins and organizer changes for this queue.
  select q.* into v_queue
  from public.queues as q
  where q.public_id = p_public_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_found');
  end if;

  v_token_hash := extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');
  select e.* into v_entry
  from public.queue_entries as e
  where e.queue_id = v_queue.id and e.guest_token_hash = v_token_hash
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_found');
  end if;

  if v_entry.status = 'waiting' then
    update public.queue_entries set status = 'cancelled' where id = v_entry.id;
    v_entry.status := 'cancelled';
  end if;

  return jsonb_build_object('ok', true, 'status', v_entry.status);
end;
$$;

revoke all on function public.join_queue(text, text, text) from public, anon, authenticated;
revoke all on function public.get_guest_entry(text, text) from public, anon, authenticated;
revoke all on function public.cancel_guest_entry(text, text) from public, anon, authenticated;
grant execute on function public.join_queue(text, text, text) to anon, authenticated;
grant execute on function public.get_guest_entry(text, text) to anon, authenticated;
grant execute on function public.cancel_guest_entry(text, text) to anon, authenticated;
