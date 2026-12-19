-- Bound public sandbox usage and mail requests independently of live stock.
create index bloomcare_test_reservations_idx on public.bloomcare_checkouts (reserved_at)
  where mode = 'test';

create or replace function public.bloomcare_reserve_payment(checkout_id uuid, payment_mode text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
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

  if payment_mode = 'live' then
    select coalesce(sum(quantity), 0) into claimed
    from public.bloomcare_checkouts
    where mode = 'live' and payment_state in ('creating', 'open', 'paid');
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
$$;

revoke all on function public.bloomcare_reserve_payment(uuid, text) from public, anon, authenticated;
grant execute on function public.bloomcare_reserve_payment(uuid, text) to service_role;
