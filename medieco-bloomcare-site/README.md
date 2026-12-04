# BloomCare site

The storefront lives under `website/bloomcare/`. The buying flow is EWN sign-in, delivery review and payment method selection in the cart, and CHIP’s hosted checkout. Verified payments create orders in the existing `medieco-core` Medieco order console. Semak Tempahan uses a one-time link sent to the receipt email to open a paid order and its delivery details.

## Deploy

1. Apply the migration in `supabase/migrations/` to `medieco-core` (`glbgrkalikmhnzmejvhi`). Deploy `bloomcare-commerce` with the files it imports from `server/bloomcare/` and `website/bloomcare/`. The function validates EWN sessions and CHIP callback signatures, so Supabase gateway JWT enforcement is disabled for this function.
2. The Vercel root directory is `medieco-bloomcare-site/website`. The rewrites in `vercel.json` keep calls to the commerce function same-origin. The Vercel review address is `https://medieco-bloomcare.vercel.app`. The public storefront is `https://medieco.my/bloomcare/`, served on Hostinger from the same static files. Hostinger forwards `/bloomcare/api/<action>/` to `bloomcare/api.php` from `hosting/hostinger/`.
3. Register the exact redirect URI `https://medieco.my/bloomcare/api/callback/` with AGMO. The current adapter expects OIDC discovery, authorization code with S256 PKCE, and UserInfo with a verified email, membership eligibility claim, and any available name, phone and address. Match the adapter to AGMO’s contract before accepting orders. If the identity provider does not expose contact fields, customers can complete them in the cart.
4. Configure Edge Function secrets in Supabase. Use the dashboard’s secret manager for credentials and a generated, base64-encoded 32-byte key for the session cookie.

| Setting | Purpose |
| --- | --- |
| `BLOOMCARE_SITE_ORIGIN` | Canonical storefront origin, `https://medieco.my` |
| `BLOOMCARE_SESSION_KEY` | Session and OIDC transaction cookie encryption |
| `BLOOMCARE_EWN_ISSUER` | AGMO OIDC issuer |
| `BLOOMCARE_EWN_CLIENT_ID`, `BLOOMCARE_EWN_CLIENT_SECRET` | AGMO client credentials |
| `BLOOMCARE_EWN_ELIGIBILITY_CLAIM`, `BLOOMCARE_EWN_ELIGIBILITY_VALUE` | Approved UserInfo claim name and eligible value |
| `BLOOMCARE_CHECKOUT_MODE` | `test` for genuine CHIP sandbox checkout, or `live` for production. Leave unset to close ordering while configuring it. |
| `CHIP_TEST_API_KEY`, `CHIP_TEST_BRAND_ID` | CHIP sandbox credentials |
| `CHIP_LIVE_API_KEY`, `CHIP_LIVE_BRAND_ID` | Live CHIP credentials |

5. In test mode, complete an eligible EWN sign-in and one successful and unsuccessful CHIP purchase. Verify signed callback delivery, payment return and order isolation. Test orders stay out of the fulfilment queue. Confirm the live brand offers DuitNow QR, FPX and cards at the actual checkout prices before switching to live.

## Fulfilment

New paid web orders have a `BC-` reference and appear as Confirmed with verified payment. Contact the customer to confirm sizes and box choices, then mark the order Processing. Adding courier details and saving the tracking number will show the shipment on the BloomCare tracker. Mark Delivered when the shipment arrives. Coordinate the twelve monthly deliveries and sponsorship allocation with the programme team.

If CHIP times out while creating a purchase, the checkout stays in `creating` to avoid a second payable link. Operations can compare the checkout ID to the CHIP purchase Reference. Release the reservation only after confirming there is no payable purchase. The checkout verifies expired open payments with CHIP before freeing a reserved place.

The existing `bloomcare-chip-sandbox` Edge Function remains available for operator tests. Customers use the commerce function and hosted CHIP checkout.

## Before launch

The public storefront shows the three plans while ordering is closed. Configure
AGMO's integration and the CHIP environment before enabling checkout. The
storefront requires a verified EWN session in either payment environment.
Use the operator sandbox for CHIP-only testing.

## Semak Tempahan

The tracking link flow uses the production order number or the checkout reference, plus the receipt email. It
runs separately from the EWN and payment configuration. Apply the tracking link
migration before deploying the Edge Function and site.

The Hostinger mailbox `noreply@medieco.my` sends BloomCare tracking links through
`smtp.hostinger.com:465`. Set its existing mailbox password as
`BLOOMCARE_SMTP_PASSWORD` in Supabase Edge Function Secrets. Supabase Auth keeps
its separate SMTP settings.

For deployments using Resend, leave `BLOOMCARE_SMTP_PASSWORD` unset and set these
two secrets:

| Setting | Purpose |
| --- | --- |
| `BLOOMCARE_TRACKING_RESEND_API_KEY` | Resend API key with sending access |
| `BLOOMCARE_TRACKING_FROM_EMAIL` | Sender on a verified Resend domain, for example `BloomCare <orders@medieco.my>` |

Disable email link rewriting for this sender. The link is valid for 15 minutes
and can be used once. A successful link opens a 30-minute session scoped to that
order. After configuring delivery, verify one paid production order with an
authorized receipt mailbox and check that a mismatched email receives no link.
