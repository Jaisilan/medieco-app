create table public.bloomcare_shipments (
  order_id uuid not null references public.orders(id) on delete cascade,
  month_number smallint not null check (month_number between 1 and 12),
  dispatch_date date,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'packing', 'packed', 'shipped', 'delivered')),
  courier_name text check (char_length(courier_name) between 1 and 100),
  tracking_number text check (char_length(tracking_number) between 1 and 120),
  tracking_url text check (char_length(tracking_url) <= 1000),
  shipped_at timestamptz,
  delivered_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (order_id, month_number)
);

alter table public.bloomcare_shipments enable row level security;
revoke all on public.bloomcare_shipments from public, anon, authenticated;
grant select, update on public.bloomcare_shipments to authenticated;
grant select, insert, update on public.bloomcare_shipments to service_role;

create policy "Active admins can manage BloomCare shipments"
on public.bloomcare_shipments for all to authenticated
using (exists (
  select 1 from public.profiles p where p.id = (select auth.uid())
    and p.role::text = 'admin' and p.status::text is distinct from 'suspended'
));

create function public.bloomcare_seed_shipments()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.bloomcare_shipments (order_id, month_number)
  select new.id, month_number from generate_series(1, 12) as month_number
  on conflict do nothing;
  return new;
end;
$$;

revoke all on function public.bloomcare_seed_shipments() from public, anon, authenticated;

create trigger bloomcare_seed_shipments
after insert on public.orders
for each row when (new.bloomcare_fulfilment_stage is not null and new.payment_status::text = 'verified')
execute function public.bloomcare_seed_shipments();

-- Preserve the shipment captured by the previous order tracker as month one.
insert into public.bloomcare_shipments (
  order_id, month_number, dispatch_date, status, courier_name, tracking_number, tracking_url, shipped_at, delivered_at
)
select o.id, month_number,
  case when o.shipped_at is not null
    then ((o.shipped_at at time zone 'Asia/Kuala_Lumpur')::date + make_interval(months => month_number - 1))::date end,
  case when month_number = 1 and o.bloomcare_fulfilment_stage in ('packing', 'packed', 'shipped', 'delivered')
    then o.bloomcare_fulfilment_stage else 'scheduled' end,
  case when month_number = 1 then left(nullif(btrim(o.courier_name), ''), 100) end,
  case when month_number = 1 then left(nullif(btrim(o.tracking_number), ''), 120) end,
  case when month_number = 1 then left(o.tracking_url, 1000) end,
  case when month_number = 1 then o.shipped_at end,
  case when month_number = 1 then o.delivered_at end
from public.orders o cross join generate_series(1, 12) as month_number
where o.bloomcare_fulfilment_stage is not null and o.payment_status::text = 'verified';

-- The previous order-level delivered state represented one parcel.
update public.orders o set order_status = 'processing', delivered_at = null
where o.bloomcare_fulfilment_stage = 'delivered' and o.order_status::text = 'delivered'
  and exists (select 1 from public.bloomcare_shipments s where s.order_id = o.id);

create function public.bloomcare_require_monthly_fulfilment()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.bloomcare_fulfilment_stage is distinct from old.bloomcare_fulfilment_stage
    and new.bloomcare_fulfilment_stage in ('packing', 'packed', 'shipped', 'delivered') then
    raise exception 'Update each parcel in Monthly shipments.' using errcode = '22023';
  end if;
  if new.order_status::text = 'delivered' and old.order_status::text is distinct from 'delivered'
    and not (select count(*) = 12 and bool_and(status = 'delivered')
      from public.bloomcare_shipments where order_id = old.id) then
    raise exception 'Mark all 12 shipments delivered before completing the order.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.bloomcare_require_monthly_fulfilment() from public, anon, authenticated;

create trigger bloomcare_require_monthly_fulfilment
before update of bloomcare_fulfilment_stage, order_status on public.orders
for each row when (old.bloomcare_fulfilment_stage is not null)
execute function public.bloomcare_require_monthly_fulfilment();

create function public.bloomcare_schedule_shipments(sale_id uuid, first_dispatch date, expected_first_date date)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  sale public.orders%rowtype;
begin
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

create function public.bloomcare_update_shipment(
  sale_id uuid, shipment_month integer, expected_updated_at timestamptz, target_status text,
  courier text default null, tracking_code text default null, courier_url text default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  sale public.orders%rowtype;
  parcel public.bloomcare_shipments%rowtype;
  stages text[] := array['scheduled', 'packing', 'packed', 'shipped', 'delivered'];
  edit_tracking boolean;
begin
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

revoke all on function public.bloomcare_schedule_shipments(uuid,date,date) from public, anon;
revoke all on function public.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) from public, anon;
grant execute on function public.bloomcare_schedule_shipments(uuid,date,date) to authenticated;
grant execute on function public.bloomcare_update_shipment(uuid,integer,timestamptz,text,text,text,text) to authenticated;
