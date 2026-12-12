import { createChipSandbox, isChipPaymentMethod } from '../../../server/bloomcare/chip.mjs';
import { plans } from '../../../website/bloomcare/catalog.js';
import { accessExpiresAt, accessHash } from './sandbox-access.ts';

const siteOrigin = 'https://medieco-bloomcare.vercel.app';
const encoder = new TextEncoder();
const headers = {
  'Access-Control-Allow-Origin': siteOrigin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-BloomCare-Sandbox-Access',
  'Cache-Control': 'no-store',
};

async function hasTestAccess(request: Request) {
  const access = request.headers.get('X-BloomCare-Sandbox-Access') ?? '';
  if (!Number.isFinite(accessExpiresAt)
    || Date.now() >= accessExpiresAt
    || !/^[a-f\d]{64}$/.test(accessHash)
    || !/^[a-f\d]{64}$/.test(access)) {
    return false;
  }
  const expected = Uint8Array.from(accessHash.match(/../g)!, (byte) => parseInt(byte, 16));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(access)));
  let difference = 0;
  for (let i = 0; i < digest.length; i++) difference |= digest[i] ^ expected[i];
  return difference === 0;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get('Origin');
  if (origin && origin !== siteOrigin) return json({ error: 'invalid_origin' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!await hasTestAccess(request)) return json({ error: 'sandbox_access_required' }, 403);

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  if (!input
    || !Object.hasOwn(plans, input.planId)
    || typeof input.reference !== 'string'
    || !/^BC-[A-F0-9]{16}$/.test(input.reference)
    || !['methods', 'create', 'status'].includes(input.action)
    || (input.method !== undefined && !isChipPaymentMethod(input.method))) {
    return json({ error: 'invalid_request' }, 400);
  }

  const apiKey = Deno.env.get('CHIP_TEST_API_KEY');
  const brandId = Deno.env.get('CHIP_TEST_BRAND_ID');
  if (!apiKey?.trim() || !brandId?.trim()) return json({ error: 'test_credentials_missing' }, 503);

  const returnUrl = new URL('/bloomcare/payment/', siteOrigin);
  returnUrl.searchParams.set('plan', input.planId);
  returnUrl.searchParams.set('chip', 'return');

  try {
    const client = createChipSandbox({ apiKey: apiKey.trim(), brandId: brandId.trim(), returnUrl: returnUrl.href });
    const order = { planId: input.planId, reference: input.reference, email: 'bloomcare-test@example.com' };
    if (input.action === 'methods') return json({ methods: await client.listPaymentMethods() });
    if (input.action === 'create') {
      const purchase = await client.createPurchase({ ...order, method: input.method });
      return 'unavailable' in purchase
        ? json({ error: 'payment_method_unavailable' }, 422)
        : json(purchase);
    }
    return json(await client.getPurchase({ ...order, purchaseId: input.purchaseId }));
  } catch (error) {
    // The adapter's errors contain only validation details and HTTP codes.
    const message = error instanceof Error ? error.message : 'CHIP request failed';
    console.error('CHIP sandbox request failed', message);
    return json({ error: 'chip_test_request_failed', detail: message }, 502);
  }
});
