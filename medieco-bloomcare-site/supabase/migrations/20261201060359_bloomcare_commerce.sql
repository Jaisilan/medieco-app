create table public.bloomcare_checkouts (
  id uuid primary key,
  mode text not null check (mode in ('live', 'test')),
  member_id text not null check (length(member_id) = 64),
  plan text not null check (plan in ('personal', 'sponsor', 'referral')),
  plan_name text not null,
  amount_sen integer not null check (amount_sen > 0),
  quantity integer not null check (quantity between 1 and 2),
  name text not null,
  email text not null,
  phone text not null,
  address text not null,
  terms_accepted_at timestamptz not null default now(),
  payment_state text not null default 'draft'
    check (payment_state in ('draft', 'creating', 'open', 'paid', 'closed')),
  chip_purchase_id uuid unique,
  checkout_url text,
  reserved_at timestamptz,
  paid_at timestamptz,
  check (payment_state not in ('open', 'paid', 'closed') or chip_purchase_id is not null),
  check ((payment_state = 'paid') = (paid_at is not null))
);

create index bloomcare_checkouts_member_paid_idx
  on public.bloomcare_checkouts (member_id, mode, paid_at desc)
  where payment_state = 'paid';

alter table public.bloomcare_checkouts enable row level security;
revoke all on public.bloomcare_checkouts from public, anon, authenticated;
grant select, insert, update on public.bloomcare_checkouts to service_role;

create function public.bloomcare_confirm_payment(checkout_id uuid, purchase_id uuid, payment_mode text, gateway_method text)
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
    order_ref := 'BC-' || upper(substr(replace(checkout.id::text, '-', ''), 1, 16));

    -- The contact row is the order's delivery snapshot, so later edits to
    -- the EWN profile cannot change where an already-paid order is sent.
    insert into public.customers (id, full_name, phone, email, address_line_1)
    values (checkout.id, checkout.name, checkout.phone, checkout.email, checkout.address);

    insert into public.orders (
      id, order_number, customer_id, subtotal, discount, delivery_fee, total_amount,
      order_status, payment_status, subscription_plan, subscription_months, customer_notes
    ) values (
      checkout.id, order_ref, checkout.id, paid_total, 0, 0, paid_total,
      'confirmed', 'verified', '12_month', 12, 'BloomCare via EWN'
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
  end if;

  update public.bloomcare_checkouts
  set payment_state = 'paid', chip_purchase_id = purchase_id, paid_at = confirmed_at, checkout_url = null
  where id = checkout_id;
end;
$$;

revoke all on function public.bloomcare_confirm_payment(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.bloomcare_confirm_payment(uuid, uuid, text, text) to service_role;

create function public.bloomcare_reserve_payment(checkout_id uuid, payment_mode text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  checkout public.bloomcare_checkouts%rowtype;
  claimed integer;
begin
  -- Serialize the live campaign capacity check across checkouts.
  if payment_mode = 'live' then
    perform pg_catalog.pg_advisory_xact_lock(874513, 200);
  end if;

  select * into strict checkout
  from public.bloomcare_checkouts
  where id = checkout_id and mode = payment_mode
  for update;

  if checkout.payment_state <> 'draft' then
    return checkout.payment_state;
  end if;

  if payment_mode = 'live' then
    select coalesce(sum(quantity), 0) into claimed
    from public.bloomcare_checkouts
    where mode = 'live' and payment_state in ('creating', 'open', 'paid');
    if claimed + checkout.quantity > 200 then
      return 'sold_out';
    end if;
  end if;

  update public.bloomcare_checkouts
  set payment_state = 'creating', reserved_at = now()
  where id = checkout_id;
  return 'reserved';
end;
$$;

revoke all on function public.bloomcare_reserve_payment(uuid, text) from public, anon, authenticated;
grant execute on function public.bloomcare_reserve_payment(uuid, text) to service_role;
