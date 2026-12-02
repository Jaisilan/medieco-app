alter table public.orders
  add column bloomcare_fulfilment_stage text
    check (bloomcare_fulfilment_stage in ('awaiting_contact', 'contacted', 'packing', 'packed', 'shipped', 'delivered')),
  add column bloomcare_fulfilment_times jsonb not null default '{}'::jsonb;

alter table public.notifications add column related_order_id uuid references public.orders(id) on delete set null;
create unique index notifications_bloomcare_paid_order_recipient
  on public.notifications (related_order_id, user_id) where type = 'bloomcare_paid';

-- Paid alerts are created by verified server-side payment handling.
create policy "BloomCare payment alerts are issued by the server"
  on public.notifications as restrictive for insert to authenticated
  with check (type is distinct from 'bloomcare_paid');

update public.orders set bloomcare_fulfilment_stage = case
  when order_status::text = 'delivered' then 'delivered'
  when shipped_at is not null or nullif(tracking_number, '') is not null then 'shipped'
  when order_status::text = 'processing' then 'packing'
  else 'awaiting_contact'
end
where customer_notes = 'BloomCare via EWN' and order_number like 'BC-%'
  and payment_status::text = 'verified';

create policy "Admins can read BloomCare order items"
  on public.order_items for select to authenticated
  using (
    exists (select 1 from public.profiles profile
      where profile.id = (select auth.uid()) and profile.role::text = 'admin'
        and profile.status::text is distinct from 'suspended')
    and exists (select 1 from public.orders sale where sale.id = order_id
      and sale.bloomcare_fulfilment_stage is not null)
  );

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
    order_ref := 'BC-' || upper(substr(replace(checkout.id::text, '-', ''), 1, 16));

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

revoke all on function public.bloomcare_confirm_payment(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.bloomcare_confirm_payment(uuid, uuid, text, text) to service_role;

create function public.bloomcare_update_fulfilment(
  order_id uuid, expected_stage text, target_stage text,
  courier text default null, tracking_code text default null, courier_url text default null
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_order public.orders%rowtype;
  stages text[] := array['awaiting_contact', 'contacted', 'packing', 'packed', 'shipped', 'delivered'];
  position integer;
  now_at timestamptz := now();
  tracking_edit boolean;
begin
  if not exists (
    select 1 from public.profiles profile where profile.id = (select auth.uid())
      and profile.role::text = 'admin' and profile.status::text is distinct from 'suspended'
  ) then
    raise exception 'Admin access is required' using errcode = '42501';
  end if;

  select * into strict current_order from public.orders
  where id = order_id and bloomcare_fulfilment_stage is not null
    and payment_status::text = 'verified' and order_status::text <> 'cancelled'
  for update;

  if current_order.bloomcare_fulfilment_stage is distinct from expected_stage then
    raise exception 'The order status has changed. Refresh and try again.' using errcode = '40001';
  end if;

  position := array_position(stages, expected_stage);
  tracking_edit := target_stage = expected_stage and target_stage in ('shipped', 'delivered');
  if target_stage is null or (not tracking_edit and target_stage is distinct from stages[position + 1]) then
    raise exception 'Select the next fulfilment stage.' using errcode = '22023';
  end if;

  if target_stage = 'shipped' or tracking_edit then
    courier := nullif(btrim(courier), '');
    tracking_code := nullif(btrim(tracking_code), '');
    courier_url := nullif(btrim(courier_url), '');
    if courier is null or tracking_code is null or char_length(courier) > 100 or char_length(tracking_code) > 120 then
      raise exception 'Enter the courier and tracking number.' using errcode = '22023';
    end if;
    if courier_url is not null and (char_length(courier_url) > 1000 or courier_url !~* '^https://[^[:space:]/]+') then
      raise exception 'Enter a secure courier URL.' using errcode = '22023';
    end if;
  end if;

  update public.orders set
    bloomcare_fulfilment_stage = target_stage,
    bloomcare_fulfilment_times = case when tracking_edit then bloomcare_fulfilment_times
      else bloomcare_fulfilment_times || jsonb_build_object(target_stage, now_at) end,
    order_status = case when target_stage = 'delivered' then 'delivered'::public.order_status
      when target_stage = 'contacted' then 'confirmed'::public.order_status else 'processing'::public.order_status end,
    courier_name = case when target_stage = 'shipped' or tracking_edit then courier else courier_name end,
    tracking_number = case when target_stage = 'shipped' or tracking_edit then tracking_code else tracking_number end,
    tracking_url = case when target_stage = 'shipped' or tracking_edit then courier_url else tracking_url end,
    shipped_at = case when target_stage = 'shipped' then coalesce(shipped_at, now_at) else shipped_at end,
    delivered_at = case when target_stage = 'delivered' then coalesce(delivered_at, now_at) else delivered_at end
  where id = order_id;
  return target_stage;
end;
$$;

revoke all on function public.bloomcare_update_fulfilment(uuid,text,text,text,text,text) from public, anon;
grant execute on function public.bloomcare_update_fulfilment(uuid,text,text,text,text,text) to authenticated;
