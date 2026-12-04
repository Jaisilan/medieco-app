create table public.bloomcare_member_email_challenges (
  id uuid primary key,
  email_hash text not null check (email_hash ~ '^[a-f0-9]{64}$'),
  code_hash text not null check (code_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  used_at timestamptz
);

create index bloomcare_member_email_challenges_created_at on public.bloomcare_member_email_challenges(created_at);
create index bloomcare_member_email_challenges_email_at on public.bloomcare_member_email_challenges(email_hash, created_at);
alter table public.bloomcare_member_email_challenges enable row level security;
revoke all on public.bloomcare_member_email_challenges from public, anon, authenticated;
grant select, insert, update, delete on public.bloomcare_member_email_challenges to service_role;

create function public.bloomcare_issue_member_code(challenge_id uuid, address_hash text, proof_hash text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  issued_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('bloomcare-member-code-issue'));
  issued_at := clock_timestamp();
  delete from public.bloomcare_member_email_challenges where created_at < issued_at - interval '1 day';

  if (select count(*) from public.bloomcare_member_email_challenges where created_at > issued_at - interval '1 minute') >= 40
    or (select count(*) from public.bloomcare_member_email_challenges) >= 1000
    or (select count(*) from public.bloomcare_member_email_challenges where email_hash = address_hash) >= 10
    or exists (
      select 1 from public.bloomcare_member_email_challenges
      where email_hash = address_hash and created_at > issued_at - interval '1 minute'
    ) then
    return false;
  end if;

  insert into public.bloomcare_member_email_challenges (id, email_hash, code_hash, created_at)
  values (challenge_id, address_hash, proof_hash, issued_at);
  return true;
end;
$$;

create function public.bloomcare_claim_member_code(challenge_id uuid, proof_hash text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with checked as (
    update public.bloomcare_member_email_challenges
    set attempts = attempts + 1,
        used_at = case when code_hash = proof_hash then clock_timestamp() else null end
    where id = challenge_id and attempts < 5 and used_at is null
      and created_at > clock_timestamp() - interval '10 minutes'
    returning code_hash = proof_hash as matched
  )
  select coalesce((select matched from checked), false);
$$;

revoke execute on function public.bloomcare_issue_member_code(uuid, text, text) from public, anon, authenticated;
grant execute on function public.bloomcare_issue_member_code(uuid, text, text) to service_role;
revoke execute on function public.bloomcare_claim_member_code(uuid, text) from public, anon, authenticated;
grant execute on function public.bloomcare_claim_member_code(uuid, text) to service_role;
