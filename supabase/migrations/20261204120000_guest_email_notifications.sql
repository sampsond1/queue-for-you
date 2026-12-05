-- Guests can opt in to a single email when they become the first person
-- waiting. The outbox keeps delivery separate from queue updates.
alter table public.queue_entries
  add column notification_email text,
  add column email_notifications boolean not null default false,
  add constraint queue_entries_notification_email_valid check (
    notification_email is null or notification_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  add constraint queue_entries_email_preference_has_address check (
    not email_notifications or notification_email is not null
  );

create table public.queue_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.queue_entries(id) on delete cascade,
  recipient_email text not null,
  guest_name text not null,
  queue_title text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);

create index queue_notification_outbox_pending_idx
  on public.queue_notification_outbox (created_at)
  where sent_at is null;

alter table public.queue_notification_outbox enable row level security;
revoke all on public.queue_notification_outbox from anon, authenticated;

create or replace function public.enqueue_front_guest_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_was_front boolean := false;
  v_front public.queue_entries%rowtype;
  v_queue_title text;
begin
  if old.status = 'waiting' and new.status <> 'waiting' then
    select not exists (
      select 1 from public.queue_entries e
      where e.queue_id = old.queue_id and e.status = 'waiting'
        and (e.order_key, e.created_at, e.id) < (old.order_key, old.created_at, old.id)
    ) into v_was_front;
    if not v_was_front then return new; end if;
    select e.* into v_front from public.queue_entries e
    where e.queue_id = old.queue_id and e.status = 'waiting'
    order by e.order_key, e.created_at, e.id limit 1;
  else
    return new;
  end if;

  if v_front.id is null or not v_front.email_notifications or v_front.notification_email is null then
    return new;
  end if;

  select q.title into v_queue_title from public.queues q where q.id = v_front.queue_id;
  insert into public.queue_notification_outbox (entry_id, recipient_email, guest_name, queue_title)
  values (v_front.id, v_front.notification_email, v_front.display_name, v_queue_title);
  return new;
end;
$$;

revoke all on function public.enqueue_front_guest_email() from public, anon, authenticated;
create trigger queue_entries_enqueue_front_email
after update of status on public.queue_entries
for each row execute function public.enqueue_front_guest_email();

-- Track explicit organizer reorders after the final order keys have been set.
-- This avoids firing during temporary re-spacing updates in the move RPC.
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
  v_old_position integer;
  v_front public.queue_entries%rowtype;
  v_queue_title text;
begin
  select q.owner_id into v_owner_id from public.queues q where q.id = p_queue_id for update;
  if not found or v_owner_id is distinct from (select auth.uid()) then
    raise exception 'Queue not found or not owned by user' using errcode = '42501';
  end if;

  select e.order_key into v_current_key from public.queue_entries e
  where e.id = p_entry_id and e.queue_id = p_queue_id and e.status = 'waiting' for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'entry_not_waiting'); end if;

  select pg_catalog.count(*)::integer into v_old_position from public.queue_entries e
  where e.queue_id = p_queue_id and e.status = 'waiting'
    and (e.order_key, e.created_at, e.id) <= (
      v_current_key,
      (select x.created_at from public.queue_entries x where x.id = p_entry_id),
      p_entry_id
    );
  select pg_catalog.count(*)::integer into v_count from public.queue_entries e
  where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id;
  if p_new_position is null or p_new_position < 1 or p_new_position > v_count + 1 then
    raise exception 'Position is outside the waiting queue' using errcode = '22023';
  end if;

  if p_new_position > 1 then
    select e.order_key into v_previous_key from public.queue_entries e
    where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id
    order by e.order_key, e.created_at, e.id offset (p_new_position - 2) limit 1;
  end if;
  if p_new_position <= v_count then
    select e.order_key into v_next_key from public.queue_entries e
    where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id
    order by e.order_key, e.created_at, e.id offset (p_new_position - 1) limit 1;
  end if;
  if v_previous_key is null then v_new_key := v_next_key - 1024;
  elsif v_next_key is null then v_new_key := v_previous_key + 1024;
  else v_new_key := v_previous_key + ((v_next_key - v_previous_key) / 2);
  end if;

  if exists (select 1 from public.queue_entries e where e.queue_id = p_queue_id
    and e.status = 'waiting' and e.id <> p_entry_id and e.order_key = v_new_key) then
    with ranked as (
      select e.id, pg_catalog.row_number() over (order by e.order_key, e.created_at, e.id) as ordinal
      from public.queue_entries e where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id
    )
    update public.queue_entries e set order_key = ranked.ordinal * 1024
    from ranked where e.id = ranked.id;
    v_previous_key := null;
    v_next_key := null;
    if p_new_position > 1 then
      select e.order_key into v_previous_key from public.queue_entries e
      where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id
      order by e.order_key, e.created_at, e.id offset (p_new_position - 2) limit 1;
    end if;
    if p_new_position <= v_count then
      select e.order_key into v_next_key from public.queue_entries e
      where e.queue_id = p_queue_id and e.status = 'waiting' and e.id <> p_entry_id
      order by e.order_key, e.created_at, e.id offset (p_new_position - 1) limit 1;
    end if;
    if v_previous_key is null then v_new_key := v_next_key - 1024;
    elsif v_next_key is null then v_new_key := v_previous_key + 1024;
    else v_new_key := v_previous_key + ((v_next_key - v_previous_key) / 2);
    end if;
  end if;

  update public.queue_entries set order_key = v_new_key where id = p_entry_id;
  if (v_old_position = 1 and p_new_position <> 1) or (v_old_position <> 1 and p_new_position = 1) then
    select e.* into v_front from public.queue_entries e
    where e.queue_id = p_queue_id and e.status = 'waiting'
    order by e.order_key, e.created_at, e.id limit 1;
    if v_front.email_notifications and v_front.notification_email is not null then
      select q.title into v_queue_title from public.queues q where q.id = p_queue_id;
      insert into public.queue_notification_outbox (entry_id, recipient_email, guest_name, queue_title)
      values (v_front.id, v_front.notification_email, v_front.display_name, v_queue_title);
    end if;
  end if;
  return jsonb_build_object('ok', true, 'position', p_new_position);
end;
$$;

revoke all on function public.organizer_move_entry(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.organizer_move_entry(uuid, uuid, integer) to authenticated;

create or replace function public.update_guest_notification_preferences(
  p_public_id text,
  p_guest_token text,
  p_email_notifications boolean,
  p_notification_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry_id uuid;
  v_email text := nullif(pg_catalog.btrim(p_notification_email), '');
begin
  if p_public_id is null or p_guest_token is null
     or char_length(p_guest_token) not between 32 and 256 then
    raise exception 'Invalid notification preference request' using errcode = '22023';
  end if;
  if p_email_notifications and (
    v_email is null or v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ) then
    raise exception 'Enter a valid email address to enable email notifications' using errcode = '22023';
  end if;

  select e.id into v_entry_id
  from public.queue_entries e
  join public.queues q on q.id = e.queue_id
  where q.public_id = p_public_id
    and e.guest_token_hash = extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256')
    and e.status = 'waiting';
  if not found then
    return jsonb_build_object('ok', false, 'code', 'entry_not_waiting');
  end if;

  update public.queue_entries
  set email_notifications = p_email_notifications,
      notification_email = case when p_email_notifications then v_email else null end
  where id = v_entry_id;
  return jsonb_build_object('ok', true, 'email_notifications', p_email_notifications,
    'notification_email', case when p_email_notifications then v_email else null end);
end;
$$;

revoke all on function public.update_guest_notification_preferences(text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.update_guest_notification_preferences(text, text, boolean, text) to anon, authenticated;

-- Return a guest's own saved preference through the existing token-protected RPC.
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
  select q.* into v_queue from public.queues q where q.public_id = p_public_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'entry_not_found'); end if;
  v_token_hash := extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');
  select e.* into v_entry from public.queue_entries e
  where e.queue_id = v_queue.id and e.guest_token_hash = v_token_hash;
  if not found then return jsonb_build_object('ok', false, 'code', 'entry_not_found'); end if;
  if v_entry.status = 'waiting' then
    select pg_catalog.count(*)::integer into v_position
    from public.queue_entries e where e.queue_id = v_queue.id and e.status = 'waiting'
      and (e.order_key, e.created_at, e.id) <= (v_entry.order_key, v_entry.created_at, v_entry.id);
  end if;
  return jsonb_build_object(
    'ok', true, 'queue_title', v_queue.title,
    'queue_status', case when v_queue.status <> 'open' then v_queue.status::text
      when v_queue.expires_at <= pg_catalog.now() then 'expired'
      when v_queue.starts_at > pg_catalog.now() then 'scheduled' else 'open' end,
    'starts_at', v_queue.starts_at, 'expires_at', v_queue.expires_at,
    'entry_id', v_entry.id, 'display_name', v_entry.display_name,
    'status', v_entry.status, 'position', v_position,
    'email_notifications', v_entry.email_notifications,
    'notification_email', v_entry.notification_email
  );
end;
$$;

revoke all on function public.get_guest_entry(text, text) from public, anon, authenticated;
grant execute on function public.get_guest_entry(text, text) to anon, authenticated;
