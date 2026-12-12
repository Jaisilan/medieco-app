alter table public.orders
  add column bloomcare_confirmation jsonb not null default '{}'::jsonb;

create function public.require_bloomcare_pad_size()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.bloomcare_fulfilment_stage in ('contacted', 'packing')
    and new.bloomcare_fulfilment_stage is distinct from old.bloomcare_fulfilment_stage
    and nullif(btrim(new.bloomcare_confirmation ->> 'pad_size'), '') is null
  then
    raise exception 'Record the customer’s pad size before confirming details or packing.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.require_bloomcare_pad_size() from public, anon, authenticated;

create trigger require_bloomcare_pad_size
before update of bloomcare_fulfilment_stage on public.orders
for each row execute function public.require_bloomcare_pad_size();

create function public.bloomcare_save_confirmation(
  order_id uuid, expected_updated_at timestamptz, details jsonb, confirm_details boolean
)
returns text
language plpgsql
security invoker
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
  if not exists (
    select 1 from public.profiles profile where profile.id = (select auth.uid())
      and profile.role::text = 'admin' and profile.status::text is distinct from 'suspended'
  ) then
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

revoke all on function public.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) from public, anon;
grant execute on function public.bloomcare_save_confirmation(uuid,timestamptz,jsonb,boolean) to authenticated;
