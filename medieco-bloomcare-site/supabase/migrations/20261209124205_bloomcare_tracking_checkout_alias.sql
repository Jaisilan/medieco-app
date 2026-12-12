create or replace function public.bloomcare_issue_tracking_link(order_reference text, receipt_email text, link_hash text)
returns text
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select checkout.id, checkout.email
    from public.orders as orders
    join public.bloomcare_checkouts as checkout on checkout.id = orders.id
    where (orders.order_number = order_reference
      or ('BC-' || upper(substr(replace(checkout.id::text, '-', ''), 1, 16))) = order_reference
      or checkout.id = case
      when order_reference ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then order_reference::uuid
      end)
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
