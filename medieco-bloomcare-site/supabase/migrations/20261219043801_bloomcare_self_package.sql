-- Preserve one payment per order and gateway for existing callers (instalment one).
-- BloomCare's verified renewal is a second payment for the same order and gateway.
alter table public.payments
  add column subscription_payment_number smallint not null default 1
  check (subscription_payment_number in (1, 2));
drop index public.payments_order_gateway_unique;
create unique index payments_order_gateway_unique
  on public.payments (order_id, gateway, subscription_payment_number);

alter table public.bloomcare_checkouts
  drop constraint bloomcare_checkouts_plan_check,
  add constraint bloomcare_checkouts_plan_check check (
    plan in ('personal', 'sponsor', 'referral', 'self-annual', 'self-split', 'self-renewal')
  ),
  add column referral_code text,
  add column box_option smallint,
  add column pad_brands text[],
  add column box_description text,
  add column renewal_for uuid references public.bloomcare_checkouts(id),
  add constraint bloomcare_self_checkout_details check (
    case plan
      when 'self-annual' then amount_sen = 38400
      when 'self-split' then amount_sen = 24000
      when 'self-renewal' then amount_sen = 16800
      else true
    end
    and ((plan = 'self-renewal') = (renewal_for is not null))
    and (plan not like 'self-%' or (
      quantity = 1 and referral_code is not null
      and box_option is not null and box_option between 1 and 5
      and pad_brands is not null and cardinality(pad_brands) = case when box_option = 4 then 2 else 1 end
      and array_position(pad_brands, null) is null
      and pad_brands <@ array['Kotex','Libresse','Laurier','Blood']
      and (box_option <> 4 or pad_brands <> array['Blood','Blood'])
      and box_description is not null
    ))
  );

-- A void gateway attempt can be replaced. At most one payable renewal can exist per subscription.
create unique index bloomcare_active_renewal on public.bloomcare_checkouts (renewal_for)
  where renewal_for is not null and payment_state <> 'closed';

create function public.bloomcare_renewal_deadline(initial_payment timestamptz)
returns date
language sql
immutable
strict
set search_path = ''
as $$
  select ((initial_payment at time zone 'Asia/Kuala_Lumpur')::date + interval '5 months')::date;
$$;
revoke all on function public.bloomcare_renewal_deadline(timestamptz) from public, anon, authenticated;
grant execute on function public.bloomcare_renewal_deadline(timestamptz) to service_role;

create function public.bloomcare_start_renewal(subscription_id uuid, owner_id text, checkout_mode text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  initial public.bloomcare_checkouts%rowtype;
  renewal_id uuid;
begin
  select * into initial from public.bloomcare_checkouts
  where id = subscription_id and member_id = owner_id and mode = checkout_mode
    and plan = 'self-split' and payment_state = 'paid'
  for update;
  if not found then return null; end if;
  if checkout_mode = 'live' and not exists (
    select 1 from public.orders where id = initial.id and order_status::text <> 'cancelled'
  ) then return null; end if;

  select id into renewal_id from public.bloomcare_checkouts
  where renewal_for = subscription_id and payment_state <> 'closed';
  if found then return renewal_id; end if;

  if (now() at time zone 'Asia/Kuala_Lumpur')::date >= public.bloomcare_renewal_deadline(initial.paid_at) then
    return null;
  end if;

  insert into public.bloomcare_checkouts (
    id, mode, member_id, plan, plan_name, amount_sen, quantity, name, email, phone, address,
    referral_code, box_option, pad_brands, box_description, renewal_for
  ) values (
    gen_random_uuid(), checkout_mode, owner_id, 'self-renewal', 'Pakej Diri Sendiri · Bulan 7–12', 16800, 1,
    initial.name, initial.email, initial.phone, initial.address,
    initial.referral_code, initial.box_option, initial.pad_brands, initial.box_description, initial.id
  ) returning id into renewal_id;
  return renewal_id;
end;
$$;
revoke all on function public.bloomcare_start_renewal(uuid,text,text) from public, anon, authenticated;
grant execute on function public.bloomcare_start_renewal(uuid,text,text) to service_role;

create or replace function public.bloomcare_seed_shipments()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.bloomcare_shipments (order_id, month_number)
  select new.id, month_number from generate_series(1, coalesce(new.subscription_months, 12)) as month_number
  on conflict do nothing;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.bloomcare_confirm_payment(checkout_id uuid, purchase_id uuid, payment_mode text, gateway_method text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  checkout public.bloomcare_checkouts%rowtype;
  paid_total numeric;
  delivery_order_id uuid;
  paid_months int;
  initial_dispatch date;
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

    delivery_order_id := coalesce(checkout.renewal_for, checkout.id);
    paid_months := case when checkout.plan in ('self-split','self-renewal') then 6 else 12 end;

    if checkout.renewal_for is not null then
      update public.orders
      set subtotal = 480, discount = 72, total_amount = 408, subscription_months = 12
      where id = delivery_order_id and bloomcare_fulfilment_stage is not null;
      if not found then raise exception 'Original BloomCare order is missing'; end if;

      select dispatch_date into initial_dispatch from public.bloomcare_shipments
      where order_id = delivery_order_id and month_number = 1;

      insert into public.bloomcare_shipments (order_id, month_number, dispatch_date)
      select delivery_order_id, month_number, (initial_dispatch + make_interval(months => month_number - 1))::date
      from generate_series(7, 12) as month_number
      on conflict do nothing;

      insert into public.order_items (
        order_id, product_name, quantity, unit_price, total_price, subscription_plan, subscription_months
      ) values (
        delivery_order_id, 'BloomCare · ' || checkout.plan_name, 1, paid_total, paid_total, '12_month', 6
      );
    else
      -- The contact row is the order's delivery snapshot, so later edits to
      -- the EWN profile cannot change where an already-paid order is sent.
      insert into public.customers (id, full_name, phone, email, address_line_1)
      values (checkout.id, checkout.name, checkout.phone, checkout.email, checkout.address);

      insert into public.orders (
        id, order_number, customer_id, subtotal, discount, delivery_fee, total_amount,
        order_status, payment_status, subscription_plan, subscription_months, customer_notes, bloomcare_fulfilment_stage, referral_code_used, bloomcare_confirmation
      ) values (
        checkout.id, order_ref, checkout.id,
        case when checkout.plan = 'self-annual' then 480 else paid_total end,
        case when checkout.plan = 'self-annual' then 96 else 0 end, 0, paid_total,
        'confirmed', 'verified', '12_month', paid_months,
        concat_ws(' · ', 'BloomCare via EWN', checkout.box_description), 'awaiting_contact', checkout.referral_code,
        case when checkout.box_description is not null
          then jsonb_build_object('box_choices', checkout.box_description) else '{}'::jsonb end
      );

      insert into public.order_items (
        order_id, product_name, quantity, unit_price, total_price, subscription_plan, subscription_months
      ) values (
        checkout.id, 'BloomCare · ' || checkout.plan_name, checkout.quantity,
        paid_total / checkout.quantity, paid_total, '12_month', paid_months
      );
    end if;

    insert into public.payments (
      order_id, amount, payment_method, payment_reference, status, verified_at, gateway,
      gateway_transaction_id, gateway_status, paid_at, payment_status, chip_purchase_id, subscription_payment_number
    ) values (
      delivery_order_id, paid_total, gateway_method, purchase_id::text, 'verified', confirmed_at, 'chip',
      purchase_id::text, 'paid', confirmed_at, 'paid', purchase_id::text,
      case when checkout.renewal_for is null then 1 else 2 end
    );

    insert into public.notifications (user_id, type, title, message, related_order_id, is_read)
    select profile.id, 'bloomcare_paid', 'BloomCare payment confirmed',
           case when checkout.renewal_for is not null then order_ref || ' confirms renewal for delivery months 7–12.'
                else order_ref || ' is ready for the customer confirmation call.' end,
           delivery_order_id, false
    from public.profiles profile
    where profile.role::text = 'admin' and profile.status::text is distinct from 'suspended'
    on conflict do nothing;
  end if;

  update public.bloomcare_checkouts
  set payment_state = 'paid', chip_purchase_id = purchase_id, paid_at = confirmed_at, checkout_url = null
  where id = checkout_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.bloomcare_reserve_payment(checkout_id uuid, payment_mode text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  checkout public.bloomcare_checkouts%rowtype;
  claimed integer;
  recent integer;
  recent_member integer;
  recent_recipient integer;
begin
  -- Serialize the live campaign capacity check across checkouts.
  if payment_mode = 'live' then
    perform pg_catalog.pg_advisory_xact_lock(874513, 200);
  elsif payment_mode = 'test' then
    perform pg_catalog.pg_advisory_xact_lock(874513, 201);
  end if;

  select * into strict checkout
  from public.bloomcare_checkouts
  where id = checkout_id and mode = payment_mode
  for update;

  if checkout.payment_state <> 'draft' then
    return checkout.payment_state;
  end if;

  if checkout.renewal_for is not null and not exists (
    select 1 from public.bloomcare_checkouts parent where parent.id = checkout.renewal_for
      and (now() at time zone 'Asia/Kuala_Lumpur')::date < public.bloomcare_renewal_deadline(parent.paid_at)
  ) then
    return 'renewal_due_date_passed';
  end if;

  if payment_mode = 'live' and checkout.renewal_for is null then
    select coalesce(sum(quantity), 0) into claimed
    from public.bloomcare_checkouts
    where mode = 'live' and renewal_for is null and payment_state in ('creating', 'open', 'paid');
    if claimed + checkout.quantity > 200 then
      return 'sold_out';
    end if;
  elsif payment_mode = 'test' then
    select count(*),
           count(*) filter (where member_id = checkout.member_id),
           count(*) filter (where lower(email) = lower(checkout.email) and payment_state in ('open','creating','paid'))
    into recent, recent_member, recent_recipient
    from public.bloomcare_checkouts
    where mode = 'test' and reserved_at >= now() - interval '1 hour';

    if recent >= 100 or recent_member >= 8 then
      return 'test_limit_reached';
    end if;
    if checkout.email <> 'bloomcare-test@example.com' and recent_recipient >= 3 then
      return 'receipt_limit_reached';
    end if;
  end if;

  update public.bloomcare_checkouts
  set payment_state = 'creating', reserved_at = now()
  where id = checkout_id;
  return 'reserved';
end;
$function$;

create or replace function public.bloomcare_issue_tracking_link(order_reference text, receipt_email text, link_hash text)
returns text
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select checkout.id, checkout.email
    from public.orders as orders
    join public.bloomcare_checkouts as checkout on coalesce(checkout.renewal_for, checkout.id) = orders.id
    where ((checkout.renewal_for is null and orders.order_number = order_reference)
      or (order_reference ~ '^(BC-)?[0-9]{6}$' and checkout.order_number in (
        regexp_replace(order_reference, '^BC-', ''),
        'BC-' || regexp_replace(order_reference, '^BC-', '')
      ))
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
