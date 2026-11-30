# BloomCare site

BloomCare’s public review site lives under `website/bloomcare/`. It includes the Malay and English landing page, referral simulator, terms, checkout preview, and order tracker.

## Website

Serve `website/` as static files and open `/bloomcare/`. The Vercel root directory is `medieco-bloomcare-site/website`, with no build step. The deployment configuration redirects `/` to `/bloomcare/` and marks review pages as noindex.

## CHIP sandbox

`server/bloomcare/chip.mjs` contains the CHIP test adapter. `supabase/functions/bloomcare-chip-sandbox/` contains the Supabase Edge Function. The browser’s sandbox endpoint is configured in `website/bloomcare/chip-sandbox.js`.

Configure the test credentials and operator access in the Supabase function environment:

- `CHIP_TEST_API_KEY`
- `CHIP_TEST_BRAND_ID`
- `BLOOMCARE_CHIP_SANDBOX_ACCESS_HASH`
- `BLOOMCARE_CHIP_SANDBOX_ACCESS_EXPIRES_AT` as a Unix timestamp in milliseconds

The server validates that CHIP purchases are in test mode. The public review flow uses sample EWN accounts and simulated checkout.
