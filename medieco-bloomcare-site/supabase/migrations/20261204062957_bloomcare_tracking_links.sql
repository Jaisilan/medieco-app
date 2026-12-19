create table public.bloomcare_tracking_links (
  checkout_id uuid primary key references public.bloomcare_checkouts(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

alter table public.bloomcare_tracking_links enable row level security;
revoke all on public.bloomcare_tracking_links from public, anon, authenticated;
grant select, insert, update on public.bloomcare_tracking_links to service_role;

create function public.bloomcare_issue_tracking_link(order_reference text, receipt_email text, link_hash text)
returns text
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select checkout.id, checkout.email
    from public.orders as orders
    join public.bloomcare_checkouts as checkout on checkout.id = orders.id
    where orders.order_number = order_reference
      and checkout.mode = 'live'
      and checkout.payment_state = 'paid'
      and lower(btrim(checkout.email)) = receipt_email
  ), issued as (
    insert into public.bloomcare_tracking_links as links (checkout_id, token_hash, issued_at, expires_at)
    select id, link_hash, now(), now() + interval '15 minutes' from candidate
    on conflict (checkout_id) do update
      set token_hash = excluded.token_hash,
          issued_at = excluded.issued_at,
          expires_at = excluded.expires_at,
          used_at = null
      where links.issued_at <= excluded.issued_at - interval '90 seconds'
    returning checkout_id
  )
  select candidate.email from candidate join issued on issued.checkout_id = candidate.id;
$$;

create function public.bloomcare_claim_tracking_link(link_hash text)
returns uuid
language sql
security invoker
set search_path = ''
as $$
  update public.bloomcare_tracking_links as links
  set used_at = now()
  from public.bloomcare_checkouts as checkout
  where links.token_hash = link_hash
    and links.used_at is null
    and links.expires_at > now()
    and checkout.id = links.checkout_id
    and checkout.mode = 'live'
    and checkout.payment_state = 'paid'
  returning links.checkout_id;
$$;

revoke execute on function public.bloomcare_issue_tracking_link(text, text, text) from public, anon, authenticated;
grant execute on function public.bloomcare_issue_tracking_link(text, text, text) to service_role;
revoke execute on function public.bloomcare_claim_tracking_link(text) from public, anon, authenticated;
grant execute on function public.bloomcare_claim_tracking_link(text) to service_role;
