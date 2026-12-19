-- The existing verified Medieco owner can list orders using the Master Admin account.
create policy "Verified Medieco owner can read orders"
on public.orders for select to authenticated
using (
  (select auth.uid()) = '5a398f37-7a9d-42d3-93ff-c3882e1e66fa'::uuid
  and exists (
    select 1 from public.profiles as owner_profile
    where owner_profile.id = (select auth.uid())
      and owner_profile.role::text = 'master_admin'
      and owner_profile.status::text = 'active'
  )
);
