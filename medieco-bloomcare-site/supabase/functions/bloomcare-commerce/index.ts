import { createChipClient, isChipPaymentMethod, paidChipStatuses } from '../../../server/bloomcare/chip.mjs';
import { plans } from '../../../website/bloomcare/catalog.js';
import { createEwn } from './ewn.ts';
import { createStore } from './store.ts';
import { createReview, sampleEmail } from './review.ts';
import { publicCheckoutTest } from './review-config.ts';

const env = (name: string) => Deno.env.get(name) ?? '';
const configuredMode = env('BLOOMCARE_CHECKOUT_MODE');
// Setting up EWN and explicitly enabling checkout displaces the review
// path. A review deployment can only reach CHIP and storage in test mode.
const review = !configuredMode && publicCheckoutTest;
const mode = review ? 'test' : configuredMode;
const mediecoOrigin = 'https://medieco.my';
const reviewOrigin = 'https://medieco-bloomcare.vercel.app';
const configuredOrigin = env('BLOOMCARE_SITE_ORIGIN');
const siteOrigin = configuredOrigin && configuredOrigin !== reviewOrigin ? configuredOrigin : mediecoOrigin;
const storeUrl = env('SUPABASE_URL');
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const chipKey = env(mode === 'live' ? 'CHIP_LIVE_API_KEY' : 'CHIP_TEST_API_KEY');
const chipBrand = env(mode === 'live' ? 'CHIP_LIVE_BRAND_ID' : 'CHIP_TEST_BRAND_ID');
const identity = {
  issuer: env('BLOOMCARE_EWN_ISSUER'),
  clientId: env('BLOOMCARE_EWN_CLIENT_ID'),
  clientSecret: env('BLOOMCARE_EWN_CLIENT_SECRET'),
  eligibilityClaim: env('BLOOMCARE_EWN_ELIGIBILITY_CLAIM'),
  eligibilityValue: env('BLOOMCARE_EWN_ELIGIBILITY_VALUE'),
  cookieKey: env('BLOOMCARE_SESSION_KEY'),
  siteOrigin,
};

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
const json = (data: unknown, status = 200, extra: HeadersInit = {}) => Response.json(data, { status, headers: { ...headers, ...extra } });
const fail = (code: string, status: number) => json({ error: code }, status);
const redirect = (location: string | URL, cookie?: string) =>
  new Response(null, { status: 303, headers: { ...headers, Location: String(location), ...(cookie && { 'Set-Cookie': cookie }) } });

function planId(value: unknown): value is keyof typeof plans {
  return typeof value === 'string' && Object.hasOwn(plans, value);
}

function field(value: unknown, max: number) {
  return typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
}

function configPresent() {
  try {
    const origin = new URL(siteOrigin);
    return origin.protocol === 'https:' && origin.origin === siteOrigin
      && ['live', 'test'].includes(mode) && Boolean(chipKey) && uuid.test(chipBrand)
      && Boolean(storeUrl && serviceKey)
      && (review || Object.values(identity).every(Boolean));
  } catch {
    return false;
  }
}

let services: ReturnType<typeof createServices> | undefined;

function createServices() {
  const store = createStore(storeUrl, serviceKey, mode);
  const chip = createChipClient({
    apiKey: chipKey,
    brandId: chipBrand,
    testMode: mode === 'test',
    successCallback: new URL('/functions/v1/bloomcare-commerce/chip-callback', storeUrl).href,
  });
  const ewn = review ? null : createEwn(identity);
  const testAccess = review ? createReview(serviceKey) : null;
  return { store, chip, ewn, testAccess };
}

type Store = ReturnType<typeof createStore>;
type Order = NonNullable<Awaited<ReturnType<Store['get']>>>;
type Chip = ReturnType<typeof createChipClient>;
type Purchase = Awaited<ReturnType<Chip['getPurchase']>>;
const changeableChipStatuses = new Set(['created', 'sent', 'viewed', 'overdue', 'error', 'blocked']);
let verificationKey: Promise<CryptoKey> | undefined;

async function validSignature(chip: Chip, raw: ArrayBuffer, signature: string) {
  if (!/^[A-Za-z0-9+/=]{128,1024}$/.test(signature)) return false;
  verificationKey ??= chip.getPublicKey().then(pem => {
    const base64 = pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g, '');
    const key = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    return crypto.subtle.importKey('spki', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  }).catch(error => {
    verificationKey = undefined;
    throw error;
  });
  const bytes = Uint8Array.from(atob(signature), char => char.charCodeAt(0));
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', await verificationKey, bytes, raw);
}

function chipOrder(order: Order) {
  const prefix = mode === 'test' ? '[TEST] BloomCare' : 'BloomCare';
  return { reference: order.id, amount: order.amount_sen, productName: `${prefix} · ${order.plan_name}` };
}

function describe(order: Order, state = order.payment_state, checkoutUrl?: string, canChangeMethod = false) {
  return {
    id: order.id,
    plan: order.plan,
    name: order.plan_name,
    amount: order.amount_sen / 100,
    quantity: order.quantity,
    state,
    ...(checkoutUrl && { checkoutUrl }),
    ...(canChangeMethod && { canChangeMethod }),
    ...(order.paid_at && { paidAt: order.paid_at, receiptEmail: order.email && order.email !== sampleEmail ? order.email : null }),
  };
}

async function reconcile(store: Store, order: Order, purchase: Purchase) {
  if (paidChipStatuses.has(purchase.status)) {
    await store.confirm(order.id, purchase.purchaseId, purchase.paymentMethod);
    const paid = await store.get(order.id, order.member_id);
    return paid ? describe(paid) : describe(order, 'paid');
  }
  if (['cancelled', 'expired'].includes(purchase.status)) {
    await store.update(order.id, { payment_state: 'eq.open', chip_purchase_id: `eq.${purchase.purchaseId}` }, { payment_state: 'closed' });
    return describe(order, 'closed');
  }
  const state = ['error', 'blocked'].includes(purchase.status) ? 'failed' :
    purchase.status.startsWith('pending_') || ['hold', 'preauthorized'].includes(purchase.status) ? 'pending' : 'open';
  const canResume = changeableChipStatuses.has(purchase.status);
  return describe(order, state, canResume ? order.checkout_url ?? undefined : undefined, canResume);
}

async function status(store: Store, chip: Chip, order: Order) {
  if (order.payment_state !== 'open' || !order.chip_purchase_id) return describe(order);
  const purchase = await chip.getPurchase({ ...chipOrder(order), purchaseId: order.chip_purchase_id });
  return reconcile(store, order, purchase);
}

async function continueWithMethod(store: Store, chip: Chip, order: Order, codes: string[]) {
  if (order.payment_state !== 'open' || !order.chip_purchase_id) return describe(order);
  const details = { ...chipOrder(order), purchaseId: order.chip_purchase_id };
  const current = await chip.getPurchase(details);

  const matches = current.allowedMethods.length > 0
    && current.allowedMethods.every(code => codes.includes(code));
  if (matches || !changeableChipStatuses.has(current.status)) {
    return reconcile(store, order, current);
  }

  // A different method gets a new checkout only once CHIP says the old
  // purchase is closed. Paid or processing purchases are reconciled first.
  const cancelled = await chip.cancelPurchase(details);
  if (changeableChipStatuses.has(cancelled.status)) throw new Error('CHIP did not close the prior purchase');
  return reconcile(store, order, cancelled);
}

async function receiveCallback(request: Request, store: Store, chip: Chip) {
  const signature = request.headers.get('x-signature');
  if (!signature) return fail('invalid_signature', 401);
  const raw = await request.arrayBuffer();
  if (raw.byteLength > 262144 || !await validSignature(chip, raw, signature)) return fail('invalid_signature', 401);
  const event = JSON.parse(new TextDecoder().decode(raw));
  if (!uuid.test(event.reference ?? '') || !uuid.test(event.id ?? '')) return fail('invalid_purchase', 400);
  const order = await store.get(event.reference);
  if (!order) return fail('order_missing', 404);
  if (order.chip_purchase_id && order.chip_purchase_id !== event.id) return fail('purchase_mismatch', 409);
  if (order.payment_state === 'paid') return json({ ok: true });
  const purchase = await chip.getPurchase({ ...chipOrder(order), purchaseId: event.id });
  if (!paidChipStatuses.has(purchase.status)) return fail('payment_not_confirmed', 409);
  await reconcile(store, order, purchase);
  return json({ ok: true });
}

function returnAfterLogin(url: URL) {
  const destination = url.searchParams.get('next');
  const plan = url.searchParams.get('plan');
  const order = url.searchParams.get('order');
  if (destination === 'order-status') return `/bloomcare/order-status/${order && uuid.test(order) ? `?order=${order}` : ''}`;
  if (destination === 'payment' && order && uuid.test(order)) return `/bloomcare/payment/?order=${order}`;
  if (planId(plan)) return `/bloomcare/cart/?plan=${plan}`;
  return '/bloomcare/#pelan';
}

function storefrontOrigin(request: Request) {
  if (!review) return siteOrigin;
  return request.headers.get('x-bloomcare-site-origin') === mediecoOrigin ? mediecoOrigin : reviewOrigin;
}

Deno.serve(async request => {
  const url = new URL(request.url);
  const route = url.pathname.split('/').filter(Boolean).at(-1);
  // Keep each sandbox session and return URL on the hostname the shopper chose.
  const requestOrigin = storefrontOrigin(request);
  if (!configPresent()) return fail('checkout_unavailable', 503);
  if (request.method === 'POST' && route !== 'chip-callback' && request.headers.get('origin') !== requestOrigin) {
    return fail('origin_not_allowed', 403);
  }

  try {
    const { store, chip, ewn, testAccess } = services ??= createServices();
    const access = ewn ?? testAccess!;
    if (route === 'checkout-mode' && request.method === 'GET') return json({ review });
    if (route === 'test-session' && request.method === 'POST') {
      if (!testAccess) return fail('not_found', 404);
      const cookie = await testAccess.authorize(request);
      return json({ ok: true }, 200, { 'Set-Cookie': cookie });
    }
    if (route === 'chip-callback' && request.method === 'POST') return await receiveCallback(request, store, chip);
    if (route === 'login' && request.method === 'GET') {
      const destination = returnAfterLogin(url);
      // Older storefront tabs can navigate here directly in test mode.
      if (!ewn) return redirect(new URL(destination, requestOrigin), await testAccess!.authorize(request));
      const start = await ewn.begin(destination);
      return redirect(start.url, start.cookie);
    }
    if (route === 'callback' && request.method === 'GET') {
      if (!ewn) return redirect(new URL('/bloomcare/#pelan', requestOrigin));
      try {
        const login = await ewn.finish(request, url.search);
        const to = login.denied ? '/bloomcare/?signin=ineligible#pelan' : login.destination;
        return redirect(new URL(to, requestOrigin), login.cookie);
      } catch {
        return redirect(new URL('/bloomcare/?signin=failed#pelan', requestOrigin));
      }
    }
    if (route === 'logout' && request.method === 'POST') {
      return json({ ok: true }, 200, { 'Set-Cookie': access.clearSession() });
    }

    const member = await access.readSession(request);
    if (!member) return fail(review ? 'test_session_required' : 'sign_in_required', 401);
    if (route === 'session' && request.method === 'GET') {
      const { name, email, phone, address } = member;
      return json({ name, email, phone, address, review });
    }
    if (route === 'orders' && request.method === 'GET') {
      const list = await store.list(member.id);
      return json({ orders: list.map(order => describe(order)), review });
    }
    if (route === 'methods' && request.method === 'GET') {
      const plan = url.searchParams.get('plan');
      if (!planId(plan)) return fail('invalid_plan', 400);
      return json({ methods: await chip.listPaymentMethods(plans[plan].price * 100) });
    }
    if (route === 'cart' && request.method === 'POST') {
      const body = await request.json();
      const { id, plan } = body;
      const name = field(body.name, 120);
      const phone = field(body.phone, 32);
      const address = field(body.address, 480);
      const receiptEmail = review && typeof body.receiptEmail === 'string' ? body.receiptEmail.trim().toLowerCase() : '';
      if (receiptEmail && (receiptEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(receiptEmail))) {
        return fail('invalid_receipt_email', 400);
      }
      const email = receiptEmail || member.email;
      if (typeof id !== 'string' || !uuid.test(id) || !planId(plan) || !name
          || !/^\+?[\d ().-]{7,32}$/.test(phone) || phone.replace(/\D/g, '').length < 7
          || address.length < 10 || body.termsAccepted !== true) {
        return fail('invalid_cart', 400);
      }
      await store.insert({
        id, plan, plan_name: plans[plan].name,
        amount_sen: plans[plan].price * 100, quantity: plans[plan].count,
        member_id: member.id, name, email, phone, address,
      });
      const order = await store.get(id, member.id);
      if (!order) return fail('order_missing', 404);
      if (order.plan !== plan) return fail('cart_changed', 409);
      await store.update(order.id, { payment_state: 'eq.draft' }, { name, email, phone, address });
      return json(describe(order));
    }

    const body = request.method === 'POST' ? await request.json() : null;
    const id = body?.id ?? url.searchParams.get('order');
    if (typeof id !== 'string' || !uuid.test(id)) return fail('order_missing', 404);
    const order = await store.get(id, member.id);
    if (!order) return fail('order_missing', 404);

    if (route === 'status' && request.method === 'GET') {
      const payment = await status(store, chip, order);
      const delivery = payment.state === 'paid' && mode === 'live' ? await store.delivery(id) : null;
      return json({ ...payment, delivery, review, testMode: mode === 'test' });
    }
    if (route === 'change-method' && request.method === 'POST') {
      if (order.payment_state !== 'open' || !order.chip_purchase_id) return json(describe(order));
      const details = { ...chipOrder(order), purchaseId: order.chip_purchase_id };
      const current = await chip.getPurchase(details);
      if (!changeableChipStatuses.has(current.status)) return json(await reconcile(store, order, current));
      const cancelled = await chip.cancelPurchase(details);
      return json(await reconcile(store, order, cancelled));
    }
    if (route === 'pay' && request.method === 'POST') {
      const method = body.method;
      if (!isChipPaymentMethod(method)) return fail('payment_method_required', 400);
      if (!['open', 'draft'].includes(order.payment_state)) return json(describe(order));
      const methods = await chip.checkoutMethods(order.amount_sen);
      const codes = methods[method];
      if (!codes.length) return fail('method_unavailable', 409);
      if (order.payment_state === 'open') return json(await continueWithMethod(store, chip, order, codes));
      let reservation = await store.reserve(id);
      if (reservation === 'sold_out') {
        const expired = await store.expiredReservations();
        if (expired.length) {
          await Promise.allSettled(expired.map(checkout => status(store, chip, checkout)));
          reservation = await store.reserve(id);
        }
      }
      if (reservation === 'sold_out') return fail('sold_out', 409);
      if (reservation === 'test_limit_reached' || reservation === 'receipt_limit_reached') return fail(reservation, 429);
      if (reservation !== 'reserved') {
        const current = await store.get(id, member.id) ?? order;
        return json(await continueWithMethod(store, chip, current, codes));
      }

      const reserved = await store.get(id, member.id).catch(async error => {
        await store.update(id, { payment_state: 'eq.creating' }, { payment_state: 'draft' });
        throw error;
      });
      if (!reserved || reserved.payment_state !== 'creating') return fail('order_changed', 409);

      let purchase;
      try {
        purchase = await chip.createPurchase({
          ...chipOrder(reserved),
          email: reserved.email,
          sendReceipt: reserved.email !== sampleEmail,
          // Use the brand's default when CHIP does not accept the storefront locale.
          language: body.language === 'en' ? 'en' : undefined,
          due: Math.floor(Date.now() / 1000) + 1800,
          returnUrl: new URL(`/bloomcare/payment/?order=${id}&chip=return`, requestOrigin).href,
        }, codes);
      } catch (error) {
        // An unknown creation result must be reconciled before another
        // purchase can be issued for the same checkout.
        if (error instanceof Error && 'definiteRejection' in error && error.definiteRejection) {
          await store.update(id, { payment_state: 'eq.creating' }, { payment_state: 'draft' });
        }
        throw error;
      }
      if ('unavailable' in purchase) {
        await store.update(id, { payment_state: 'eq.creating' }, { payment_state: 'draft' });
        return fail('method_unavailable', 409);
      }
      const opened = await store.update(id, { payment_state: 'eq.creating' }, {
        payment_state: 'open',
        chip_purchase_id: purchase.purchaseId,
        checkout_url: purchase.checkoutUrl,
      });
      if (!opened) return json(describe(await store.get(id, member.id) ?? order));
      return json(await reconcile(store, opened, purchase));
    }
    return fail('route_not_found', 404);
  } catch (error) {
    console.error('BloomCare commerce request failed', route, error instanceof Error ? error.name : 'Unknown');
    return fail('checkout_error', 502);
  }
});
