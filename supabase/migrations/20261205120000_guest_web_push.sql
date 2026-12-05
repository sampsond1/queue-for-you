-- Store one Web Push subscription per waiting queue entry. Access is through
-- token checked RPCs only; raw endpoints and encryption keys are not public.
create table public.queue_push_subscriptions (
  entry_id uuid primary key references public.queue_entries(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  constraint queue_push_endpoint_length check (char_length(endpoint) between 1 and 2048),
  constraint queue_push_keys_length check (char_length(p256dh) between 1 and 256 and char_length(auth) between 1 and 256)
);
alter table public.queue_push_subscriptions enable row level security;
revoke all on public.queue_push_subscriptions from anon, authenticated;

create table public.queue_push_outbox (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null unique references public.queue_entries(id) on delete cascade,
  queue_title text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);
alter table public.queue_push_outbox enable row level security;
revoke all on public.queue_push_outbox from anon, authenticated;

create or replace function public.save_guest_push_subscription(
  p_public_id text, p_guest_token text, p_subscription jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_entry_id uuid; v_entry public.queue_entries%rowtype; v_endpoint text; v_p256dh text; v_auth text; v_title text;
begin
  if p_guest_token is null or char_length(p_guest_token) not between 32 and 256
    or jsonb_typeof(p_subscription) <> 'object' then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;
  v_endpoint := p_subscription->>'endpoint';
  v_p256dh := p_subscription#>>'{keys,p256dh}';
  v_auth := p_subscription#>>'{keys,auth}';
  if v_endpoint is null or v_endpoint !~ '^https://' or char_length(v_endpoint) > 2048
    or v_p256dh is null or char_length(v_p256dh) > 256
    or v_auth is null or char_length(v_auth) > 256 then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;
  select e.id into v_entry_id from public.queue_entries e
  join public.queues q on q.id = e.queue_id
  where q.public_id = p_public_id and e.status = 'waiting'
    and e.guest_token_hash = extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');
  if not found then return jsonb_build_object('ok', false, 'code', 'entry_not_waiting'); end if;
  insert into public.queue_push_subscriptions(entry_id, endpoint, p256dh, auth)
  values (v_entry_id, v_endpoint, v_p256dh, v_auth)
  on conflict (entry_id) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh,
    auth = excluded.auth, created_at = now();
  select e.* into v_entry from public.queue_entries e where e.id = v_entry_id;
  if not exists (select 1 from public.queue_entries e where e.queue_id = v_entry.queue_id
    and e.status = 'waiting' and (e.order_key, e.created_at, e.id) < (v_entry.order_key, v_entry.created_at, v_entry.id)) then
    select q.title into v_title from public.queues q where q.id = v_entry.queue_id;
    insert into public.queue_push_outbox(entry_id, queue_title) values (v_entry_id, v_title)
    on conflict (entry_id) do nothing;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.save_guest_push_subscription(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_guest_push_subscription(text, text, jsonb) to anon, authenticated;

create or replace function public.remove_guest_push_subscription(p_public_id text, p_guest_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_guest_token is null or char_length(p_guest_token) not between 32 and 256 then
    raise exception 'Invalid push subscription request' using errcode = '22023';
  end if;
  delete from public.queue_push_subscriptions s using public.queue_entries e, public.queues q
  where s.entry_id = e.id and e.queue_id = q.id and q.public_id = p_public_id
    and e.guest_token_hash = extensions.digest(pg_catalog.convert_to(p_guest_token, 'UTF8'), 'sha256');
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.remove_guest_push_subscription(text, text) from public, anon, authenticated;
grant execute on function public.remove_guest_push_subscription(text, text) to anon, authenticated;

-- Any queue transition that makes a subscribed guest the first waiting entry
-- creates at most one push event for that guest. The payload omits guest names.
create or replace function public.enqueue_front_guest_push()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_front public.queue_entries%rowtype; v_title text;
begin
  if new.status = 'waiting' then
    select e.* into v_front from public.queue_entries e
    where e.queue_id = new.queue_id and e.status = 'waiting'
    order by e.order_key, e.created_at, e.id limit 1;
    if v_front.id = new.id and exists (
      select 1 from public.queue_push_subscriptions s where s.entry_id = new.id
    ) then
      select q.title into v_title from public.queues q where q.id = new.queue_id;
      insert into public.queue_push_outbox(entry_id, queue_title)
      values (new.id, v_title) on conflict (entry_id) do nothing;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.enqueue_front_guest_push() from public, anon, authenticated;
create trigger queue_entries_enqueue_front_push
after update of status, order_key on public.queue_entries
for each row execute function public.enqueue_front_guest_push();
