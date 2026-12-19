-- Mirror the portal's staff roles for BloomCare fulfilment only.
create schema bloomcare_private;
revoke all on schema bloomcare_private from public, anon, authenticated;
grant usage on schema bloomcare_private to authenticated;

-- Customer profile updates cannot confer staff access or remove a suspension.
create function bloomcare_private.protect_profile_access()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  actor_role text;
begin
  select role::text into actor_role from public.profiles
  where id = (select auth.uid()) and status::text is distinct from 'suspended';

  if actor_role is null or actor_role not in ('admin', 'master_admin') then
    raise exception 'Only an active administrator can change roles or account status.' using errcode = '42501';
  end if;
  if actor_role <> 'master_admin' and (old.role::text = 'master_admin' or new.role::text = 'master_admin') then
    raise exception 'Only a Master Admin can change Master Admin access.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function bloomcare_private.protect_profile_access() from public, anon, authenticated;

create trigger bloomcare_protect_profile_access
before update of role, status on public.profiles
for each row when (
  current_user in ('anon', 'authenticated')
  and (old.role is distinct from new.role or old.status is distinct from new.status)
)
execute function bloomcare_private.protect_profile_access();

create function bloomcare_private.is_fulfilment_staff()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid())
      and role::text in ('admin', 'master_admin', 'order_manager', 'affiliate_manager', 'support_staff', 'product_manager')
      and status::text is distinct from 'suspended'
  );
$$;

revoke all on function bloomcare_private.is_fulfilment_staff() from public, anon;
grant execute on function bloomcare_private.is_fulfilment_staff() to authenticated;

-- Consult the paid order as the function owner to avoid an RLS cycle
-- between the customer and order policies.
create function bloomcare_private.can_read_delivery_snapshot(snapshot_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select bloomcare_private.is_fulfilment_staff() and exists (
    select 1 from public.orders
    where customer_id = snapshot_id
      and bloomcare_fulfilment_stage is not null
      and payment_status::text = 'verified'
  );
$$;

revoke all on function bloomcare_private.can_read_delivery_snapshot(uuid) from public, anon;
grant execute on function bloomcare_private.can_read_delivery_snapshot(uuid) to authenticated;

-- Apply the same suspension check to the legacy Admin policies on these tables.
alter policy "Admins full access orders" on public.orders to authenticated
using (exists (
  select 1 from public.profiles p where p.id = (select auth.uid())
    and p.role::text = 'admin' and p.status::text is distinct from 'suspended'
));

alter policy "Admins full access customers" on public.customers to authenticated
using (exists (
  select 1 from public.profiles p where p.id = (select auth.uid())
    and p.role::text = 'admin' and p.status::text is distinct from 'suspended'
));

create policy "Portal staff can read paid BloomCare orders"
on public.orders for select to authenticated
using (
  (select bloomcare_private.is_fulfilment_staff())
  and bloomcare_fulfilment_stage is not null and payment_status::text = 'verified'
);

create policy "Portal staff can read BloomCare delivery snapshots"
on public.customers for select to authenticated
using (bloomcare_private.can_read_delivery_snapshot(id));

create policy "Portal staff can read BloomCare order items"
on public.order_items for select to authenticated
using (
  (select bloomcare_private.is_fulfilment_staff())
  and exists (
    select 1 from public.orders sale where sale.id = order_id
      and sale.bloomcare_fulfilment_stage is not null and sale.payment_status::text = 'verified'
  )
);

create policy "Portal staff can read BloomCare monthly shipments"
on public.bloomcare_shipments for select to authenticated
using ((select bloomcare_private.is_fulfilment_staff()));

create or replace function public.bloomcare_update_fulfilment(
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
  if not bloomcare_private.is_fulfilment_staff() then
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

create function bloomcare_private.bloomcare_save_confirmation(
  order_id uuid, expected_updated_at timestamptz, details jsonb, confirm_details boolean
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale public.orders%rowtype;
  recipient text := nullif(btrim(details ->> 'recipient'), '');
  new_phone text := nullif(btrim(details ->> 'phone'), '');
  address text := nullif(btrim(details ->> 'address'), '');
  pad_size text := nullif(btrim(details ->> 'pad_size'), '');
  box_choices text := nullif(btrim(details ->> 'box_choices'), '');
  call_notes text := nullif(btrim(details ->> 'call_notes'), '');
begin
  if not bloomcare_private.is_fulfilment_staff() then
    raise exception 'Admin access is required' using errcode = '42501';
  end if;

  select * into strict sale from public.orders
  where id = order_id and bloomcare_fulfilment_stage is not null
    and payment_status::text = 'verified' and order_status::text <> 'cancelled'
  for update;

  if sale.updated_at is distinct from expected_updated_at then
    raise exception 'The order was updated by another staff member. Refresh and try again.' using errcode = '40001';
  end if;
  if sale.customer_id is distinct from sale.id then
    raise exception 'This order has no BloomCare delivery snapshot.' using errcode = '22023';
  end if;
  if recipient is null or char_length(recipient) > 120
    or new_phone is null or new_phone !~ '^\+?[0-9 ().-]{7,32}$'
    or char_length(regexp_replace(new_phone, '[^0-9]', '', 'g')) < 7
    or address is null or char_length(address) not between 10 and 480
  then
    raise exception 'Enter a valid delivery name, phone number and address.' using errcode = '22023';
  end if;
  if char_length(pad_size) > 100 or char_length(box_choices) > 800 or char_length(call_notes) > 1200 then
    raise exception 'The pad size or notes exceed the allowed length.' using errcode = '22023';
  end if;
  if confirm_details and (sale.bloomcare_fulfilment_stage <> 'awaiting_contact' or pad_size is null) then
    raise exception 'Record the customer’s pad size before confirming the call.' using errcode = '22023';
  end if;
  if pad_size is null and nullif(btrim(sale.bloomcare_confirmation ->> 'pad_size'), '') is not null then
    raise exception 'Enter the confirmed pad size.' using errcode = '22023';
  end if;

  update public.customers set full_name = recipient, phone = new_phone,
    address_line_1 = address where id = sale.customer_id;
  update public.orders set bloomcare_confirmation = jsonb_strip_nulls(jsonb_build_object(
    'pad_size', pad_size, 'box_choices', box_choices, 'call_notes', call_notes
  )), updated_at = now() where id = sale.id;

  if confirm_details then
    return public.bloomcare_update_fulfilment(sale.id, 'awaiting_contact', 'contacted');
  end if;
  return sale.bloomcare_fulfilment_stage;
end;
$$;

revoke all on function bloomcare_private.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) from public, anon;
grant execute on function bloomcare_private.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) to authenticated;

create or replace function public.bloomcare_save_confirmation(
  order_id uuid, expected_updated_at timestamptz, details jsonb, confirm_details boolean
)
returns text
language sql
security invoker
set search_path = ''
as $$
  select bloomcare_private.bloomcare_save_confirmation($1, $2, $3, $4);
$$;

revoke all on function public.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) from public, anon;
grant execute on function public.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) to authenticated;

create function bloomcare_private.bloomcare_schedule_shipments(sale_id uuid, first_dispatch date, expected_first_date date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale public.orders%rowtype;
begin
  if not bloomcare_private.is_fulfilment_staff() then
    raise exception 'BloomCare fulfilment access is required.' using errcode = '42501';
  end if;

  select * into sale from public.orders o
  where o.id = sale_id and o.payment_status::text = 'verified'
    and o.order_status::text <> 'cancelled' and o.bloomcare_fulfilment_stage not in ('awaiting_contact')
  for update;
  if not found then raise exception 'Confirm the customer’s details before scheduling shipments.' using errcode = '42501'; end if;

  if first_dispatch is null or first_dispatch < (now() at time zone 'Asia/Kuala_Lumpur')::date then
    raise exception 'Enter a first dispatch date on or after today.' using errcode = '22023';
  end if;
  if (select dispatch_date from public.bloomcare_shipments where order_id = sale.id and month_number = 1)
      is distinct from expected_first_date then
    raise exception 'The schedule has changed. Refresh and try again.' using errcode = '40001';
  end if;
  if exists (select 1 from public.bloomcare_shipments where order_id = sale.id and status in ('shipped', 'delivered') and dispatch_date is not null) then
    raise exception 'The schedule cannot be reset after a parcel is shipped.' using errcode = '22023';
  end if;

  update public.bloomcare_shipments s
  set dispatch_date = (first_dispatch + make_interval(months => s.month_number - 1))::date, updated_at = now()
  where s.order_id = sale.id;
  if not found then raise exception 'No shipment schedule is available.' using errcode = '42501'; end if;
end;
$$;

revoke all on function bloomcare_private.bloomcare_schedule_shipments(uuid,date,date) from public, anon;
grant execute on function bloomcare_private.bloomcare_schedule_shipments(uuid,date,date) to authenticated;

create or replace function public.bloomcare_schedule_shipments(sale_id uuid, first_dispatch date, expected_first_date date)
returns void
language sql
security invoker
set search_path = ''
as $$
  select bloomcare_private.bloomcare_schedule_shipments($1, $2, $3);
$$;

revoke all on function public.bloomcare_schedule_shipments(uuid,date,date) from public, anon;
grant execute on function public.bloomcare_schedule_shipments(uuid,date,date) to authenticated;

create function bloomcare_private.bloomcare_update_shipment(
  sale_id uuid, shipment_month integer, expected_updated_at timestamptz, target_status text,
  courier text default null, tracking_code text default null, courier_url text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale public.orders%rowtype;
  parcel public.bloomcare_shipments%rowtype;
  stages text[] := array['scheduled', 'packing', 'packed', 'shipped', 'delivered'];
  edit_tracking boolean;
begin
  if not bloomcare_private.is_fulfilment_staff() then
    raise exception 'BloomCare fulfilment access is required.' using errcode = '42501';
  end if;

  select * into sale from public.orders o
  where o.id = sale_id and o.payment_status::text = 'verified'
    and o.order_status::text <> 'cancelled' and o.bloomcare_fulfilment_stage not in ('awaiting_contact')
  for update;
  if not found then raise exception 'Confirm the customer’s details before updating shipments.' using errcode = '42501'; end if;

  select * into parcel from public.bloomcare_shipments s
  where s.order_id = sale.id and s.month_number = shipment_month for update;
  if not found then raise exception 'Shipment not available.' using errcode = '42501'; end if;
  if parcel.updated_at is distinct from expected_updated_at then
    raise exception 'The shipment has changed. Refresh and try again.' using errcode = '40001';
  end if;
  if parcel.dispatch_date is null then
    raise exception 'Set up the dispatch dates first.' using errcode = '22023';
  end if;

  edit_tracking := target_status = parcel.status and target_status in ('shipped', 'delivered');
  if target_status is null or (not edit_tracking and target_status is distinct from stages[array_position(stages, parcel.status) + 1]) then
    raise exception 'Select the next shipment status.' using errcode = '22023';
  end if;

  if target_status = 'shipped' or edit_tracking then
    courier := nullif(btrim(courier), '');
    tracking_code := nullif(btrim(tracking_code), '');
    courier_url := nullif(btrim(courier_url), '');
    if courier is null or char_length(courier) > 100 or tracking_code is null or char_length(tracking_code) > 120 then
      raise exception 'Enter the courier and tracking number.' using errcode = '22023';
    end if;
    if courier_url is not null and (char_length(courier_url) > 1000 or courier_url !~* '^https://[^[:space:]/@]+(/[^[:space:]]*|[?#][^[:space:]]*)?$') then
      raise exception 'Enter a secure courier URL.' using errcode = '22023';
    end if;
  end if;

  update public.bloomcare_shipments s set
    status = target_status,
    courier_name = case when target_status = 'shipped' or edit_tracking then courier else s.courier_name end,
    tracking_number = case when target_status = 'shipped' or edit_tracking then tracking_code else s.tracking_number end,
    tracking_url = case when target_status = 'shipped' or edit_tracking then courier_url else s.tracking_url end,
    shipped_at = case when target_status = 'shipped' then coalesce(s.shipped_at, now()) else s.shipped_at end,
    delivered_at = case when target_status = 'delivered' then coalesce(s.delivered_at, now()) else s.delivered_at end,
    updated_at = now()
  where s.order_id = sale.id and s.month_number = shipment_month;

  if target_status = 'delivered' and (select count(*) = 12 and bool_and(status = 'delivered')
        from public.bloomcare_shipments s where s.order_id = sale.id) then
    update public.orders o set order_status = 'delivered', delivered_at = now() where o.id = sale.id;
  elsif sale.order_status::text = 'confirmed' then
    update public.orders o set order_status = 'processing' where o.id = sale.id;
  end if;
end;
$$;

revoke all on function bloomcare_private.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) from public, anon;
grant execute on function bloomcare_private.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) to authenticated;

create or replace function public.bloomcare_update_shipment(
  sale_id uuid, shipment_month integer, expected_updated_at timestamptz, target_status text,
  courier text default null, tracking_code text default null, courier_url text default null
)
returns void
language sql
security invoker
set search_path = ''
as $$
  select bloomcare_private.bloomcare_update_shipment($1, $2, $3, $4, $5, $6, $7);
$$;

revoke all on function public.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) from public, anon;
grant execute on function public.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) to authenticated;
