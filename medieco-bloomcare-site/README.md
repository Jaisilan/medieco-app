# BloomCare site

The storefront lives under `website/bloomcare/`. The buying flow verifies access to the customer’s Warisan email, checks their membership, then opens the cart for delivery details and payment. Verified payments create orders in the existing `medieco-core` Medieco order console. Semak Tempahan uses a one-time link sent to the receipt email to open a paid order and its delivery details.

## Deploy

1. Apply the migration in `supabase/migrations/` to `medieco-core` (`glbgrkalikmhnzmejvhi`). Deploy `bloomcare-commerce` with the files it imports from `server/bloomcare/` and `website/bloomcare/`. The function validates EWN sessions and CHIP callback signatures, so Supabase gateway JWT enforcement is disabled for this function.
2. The public storefront is `https://medieco.my/bloomcare/`, served on Hostinger. Hostinger forwards `/bloomcare/api/<action>/` to `bloomcare/api.php` from `hosting/hostinger/`. BloomCare links on `www.medieco.my` and the former Vercel review address redirect to the public storefront. The Vercel root directory is `medieco-bloomcare-site/website`.
3. Use Warisan’s Partner Member Lookup API from the Edge Function. Before calling it, verify access to the submitted email with a six-digit, one-time BloomCare code. The email link fills the code in the original checkout browser, where the customer confirms it. Registered members with `onboarding` or `active` status can continue. Inactive and pending-deletion accounts are ineligible. The cart prefills name, email and phone. Customers enter their delivery address in the cart.
4. Configure Edge Function secrets in Supabase. The Hostinger mailbox sends membership codes, payment receipts and tracking links. BloomCare requests no CHIP receipt email for new purchases.

| Setting | Purpose |
| --- | --- |
| `BLOOMCARE_SITE_ORIGIN` | Canonical storefront origin, `https://medieco.my` |
| `BLOOMCARE_EWN_STAGING_PARTNER_KEY` | Warisan staging key used when checkout runs in test mode |
| `BLOOMCARE_EWN_PRODUCTION_PARTNER_KEY` | Warisan production key used when checkout runs in live mode |
| `BLOOMCARE_CHECKOUT_ENABLED` | Set to `true` after the site, member verification, and payment setup are ready. Leave unset to keep checkout closed. |
| `BLOOMCARE_CHECKOUT_MODE` | `test` for genuine CHIP sandbox checkout, or `live` for production. Leave unset to close ordering while configuring it. |
| `CHIP_TEST_API_KEY`, `CHIP_TEST_BRAND_ID` | CHIP sandbox credentials |
| `CHIP_LIVE_API_KEY`, `CHIP_LIVE_BRAND_ID` | Live CHIP credentials |

5. In staging, confirm that consenting members with `active` and `onboarding` status can receive a code and proceed to the cart. Verify the unregistered and ineligible responses. When payment testing resumes, complete one successful and one unsuccessful CHIP purchase. Verify signed callback delivery, payment return and order isolation. Test orders stay out of the fulfilment queue. Confirm FPX and any available card methods at the actual checkout prices.

## Fulfilment

New paid web orders use a shared reference such as `BC-100000` on the receipt, admin order and customer tracker. Earlier receipts retain their references. Confirm the customer’s sizes and box choices, then set the first dispatch date in Monthly shipments. For each month, enter the courier and its tracking number when the parcel is dispatched. The customer sees the 12 shipments in Semak Tempahan. Complete the annual order when all 12 shipments are delivered.

If CHIP times out while creating a purchase, the checkout stays in `creating` to avoid a second payable link. Operations can compare the checkout ID to the CHIP purchase Reference. Release the reservation only after confirming there is no payable purchase. The checkout verifies expired open payments with CHIP before freeing a reserved place.

The existing `bloomcare-chip-sandbox` Edge Function remains available for operator tests. Customers use the commerce function and hosted CHIP checkout.

## Before launch

The public storefront shows the three plans while ordering is closed. Configure
AGMO's integration and the CHIP environment before enabling checkout. The
storefront requires verified mailbox access and an eligible Warisan membership in either payment environment.
Use the operator sandbox for CHIP-only testing.

## Semak Tempahan

Semak Tempahan opens the latest paid order for a verified customer and lists their other paid orders.
After payment confirmation, the browser remembers order access for seven days. Customers who need to sign in
enter the receipt email and a six-digit email code on the same page. Tracking sign-in runs independently of
EWN and payment availability. Use the existing member email challenge and tracking migrations.

Add `BLOOMCARE_SMTP_PASSWORD` in the Supabase Edge Function secrets for the
existing Hostinger mailbox `noreply@medieco.my`. BloomCare sends as
`BloomCare <noreply@medieco.my>` through `smtp.hostinger.com:465` with TLS.
Supabase Auth uses its own SMTP settings. Check the Edge Function email flow
with an approved inbox before opening public checkout.

Deployments that already use Resend can keep these settings instead by leaving
`BLOOMCARE_SMTP_PASSWORD` unset:

| Setting | Purpose |
| --- | --- |
| `BLOOMCARE_TRACKING_RESEND_API_KEY` | Resend API key with sending access |
| `BLOOMCARE_TRACKING_FROM_EMAIL` | Sender on a verified Resend domain, for example `BloomCare <orders@medieco.my>` |

Previously issued tracking links still open a 30-minute session scoped to one order after a successful claim.
Verify order access with an authorized receipt mailbox and check that a different verified account cannot
view the order.
