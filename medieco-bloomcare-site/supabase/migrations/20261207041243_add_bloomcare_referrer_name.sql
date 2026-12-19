alter table public.bloomcare_checkouts
  add column referrer_name text
    constraint bloomcare_checkout_referrer_name_valid
      check (referrer_name is null or (char_length(referrer_name) between 1 and 120 and referrer_name ~ '[^[:space:]]'));
