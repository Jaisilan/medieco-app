-- Leave existing references usable and allocate a six-digit number to new carts.
create sequence public.bloomcare_order_number_seq minvalue 100000 maxvalue 999999;
revoke all on sequence public.bloomcare_order_number_seq from public, anon, authenticated;
grant usage on sequence public.bloomcare_order_number_seq to service_role;

alter table public.bloomcare_checkouts
  add column order_number text unique check (order_number ~ '^[0-9]{6}$'),
  add column receipt_provider text not null default 'chip' check (receipt_provider in ('chip', 'bloomcare')),
  add column receipt_claimed_at timestamptz,
  add column receipt_sent_at timestamptz;

alter table public.bloomcare_checkouts
  alter column order_number set default nextval('public.bloomcare_order_number_seq'::regclass)::text;

update public.bloomcare_checkouts set order_number = default where payment_state = 'draft';

create or replace function public.bloomcare_confirm_payment(checkout_id uuid, purchase_id uuid, payment_mode text, gateway_method text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  checkout public.bloomcare_checkouts%rowtype;
  paid_total numeric;
  order_ref text;
  confirmed_at timestamptz := now();
begin
  select * into strict checkout
  from public.bloomcare_checkouts
  where id = checkout_id and mode = payment_mode
  for update;

  if checkout.chip_purchase_id is distinct from purchase_id
     and (checkout.chip_purchase_id is not null or checkout.payment_state <> 'creating') then
    raise exception 'CHIP purchase does not match checkout';
  end if;
  if checkout.payment_state = 'paid' then
    return;
  end if;
  if checkout.payment_state not in ('creating', 'open') then
    raise exception 'Checkout cannot be marked paid';
  end if;

  if payment_mode = 'live' then
    paid_total := checkout.amount_sen::numeric / 100;
    order_ref := coalesce(checkout.order_number, 'BC-' || upper(substr(replace(checkout.id::text, '-', ''), 1, 16)));

    -- The contact row is the order's delivery snapshot, so later edits to
    -- the EWN profile cannot change where an already-paid order is sent.
    insert into public.customers (id, full_name, phone, email, address_line_1)
    values (checkout.id, checkout.name, checkout.phone, checkout.email, checkout.address);

    insert into public.orders (
      id, order_number, customer_id, subtotal, discount, delivery_fee, total_amount,
      order_status, payment_status, subscription_plan, subscription_months, customer_notes, bloomcare_fulfilment_stage
    ) values (
      checkout.id, order_ref, checkout.id, paid_total, 0, 0, paid_total,
      'confirmed', 'verified', '12_month', 12, 'BloomCare via EWN', 'awaiting_contact'
    );

    insert into public.order_items (
      order_id, product_name, quantity, unit_price, total_price, subscription_plan, subscription_months
    ) values (
      checkout.id, 'BloomCare · ' || checkout.plan_name, checkout.quantity,
      paid_total / checkout.quantity, paid_total, '12_month', 12
    );

    insert into public.payments (
      order_id, amount, payment_method, payment_reference, status, verified_at, gateway,
      gateway_transaction_id, gateway_status, paid_at, payment_status, chip_purchase_id
    ) values (
      checkout.id, paid_total, gateway_method, purchase_id::text, 'verified', confirmed_at, 'chip',
      purchase_id::text, 'paid', confirmed_at, 'paid', purchase_id::text
    );

    insert into public.notifications (user_id, type, title, message, related_order_id, is_read)
    select profile.id, 'bloomcare_paid', 'BloomCare payment confirmed',
           order_ref || ' is ready for the customer confirmation call.',
           checkout.id, false
    from public.profiles profile
    where profile.role::text = 'admin' and profile.status::text is distinct from 'suspended'
    on conflict do nothing;
  end if;

  update public.bloomcare_checkouts
  set payment_state = 'paid', chip_purchase_id = purchase_id, paid_at = confirmed_at, checkout_url = null
  where id = checkout_id;
end;
$$;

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
    where (orders.order_number = order_reference or checkout.id = case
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
