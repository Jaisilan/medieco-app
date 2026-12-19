import { createChipClient, isChipPaymentMethod, paidChipStatuses } from '../../../server/bloomcare/chip.mjs';
import { boxSelection, plans } from '../../../website/bloomcare/catalog.js';
import { createEwn } from './ewn.ts';
import { createMailer } from './mail.ts';
import { createReceiptPdf, receiptPaymentDate, receiptSupport } from './receipt-pdf.ts';
import { createStore } from './store.ts';
import { createTracking } from './tracking.ts';

const env = (name: string) => Deno.env.get(name) ?? '';
const mode = env('BLOOMCARE_CHECKOUT_MODE');
const checkoutEnabled = env('BLOOMCARE_CHECKOUT_ENABLED') === 'true';
const mediecoOrigin = 'https://medieco.my';
const configuredOrigin = env('BLOOMCARE_SITE_ORIGIN');
const siteOrigin = configuredOrigin && configuredOrigin !== 'https://medieco-bloomcare.vercel.app' ? configuredOrigin : mediecoOrigin;
const storeUrl = env('SUPABASE_URL');
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
const mailer = createMailer({
  smtpPassword: env('BLOOMCARE_SMTP_PASSWORD'),
  resendKey: env('BLOOMCARE_TRACKING_RESEND_API_KEY'),
  resendSender: env('BLOOMCARE_TRACKING_FROM_EMAIL'),
});
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const chipKey = env(mode === 'live' ? 'CHIP_LIVE_API_KEY' : 'CHIP_TEST_API_KEY');
const chipBrand = env(mode === 'live' ? 'CHIP_LIVE_BRAND_ID' : 'CHIP_TEST_BRAND_ID');
const lookupEnvironment = mode === 'test' ? 'staging' : 'production';
const ewn = createEwn({
  environment: lookupEnvironment,
  key: env(lookupEnvironment === 'staging' ? 'BLOOMCARE_EWN_STAGING_PARTNER_KEY' : 'BLOOMCARE_EWN_PRODUCTION_PARTNER_KEY'),
  serviceKey, siteOrigin, mailer,
});
const tracking = createTracking({
  siteOrigin: mediecoOrigin, storeUrl, serviceKey, mailer,
  readMember: request => mode === 'test' ? Promise.resolve(null) : ewn.readSession(request),
  clearMember: ewn.clearSession,
});

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
function json(data: unknown, status = 200, ...cookies: string[]) {
  const responseHeaders = new Headers(headers);
  for (const cookie of cookies) responseHeaders.append('Set-Cookie', cookie);
  return Response.json(data, { status, headers: responseHeaders });
}
const fail = (code: string, status: number) => json({ error: code }, status);
const redirect = (location: string | URL, cookie?: string) =>
  new Response(null, { status: 303, headers: { ...headers, Location: String(location), ...(cookie && { 'Set-Cookie': cookie }) } });

function planId(value: unknown): value is keyof typeof plans {
  return typeof value === 'string' && Object.hasOwn(plans, value);
}

function newPlan(value: unknown): value is 'self-annual' | 'self-split' {
  return value === 'self-annual' || value === 'self-split';
}

function field(value: unknown, max: number) {
  return typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
}

function configPresent() {
  try {
    const origin = new URL(siteOrigin);
    return checkoutEnabled && origin.protocol === 'https:' && origin.origin === siteOrigin
      && ['live', 'test'].includes(mode) && Boolean(chipKey) && uuid.test(chipBrand)
      && Boolean(storeUrl && serviceKey)
      && ewn.available;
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
  return { store, chip };
}

type Store = ReturnType<typeof createStore>;
type Order = NonNullable<Awaited<ReturnType<Store['get']>>>;
type Chip = ReturnType<typeof createChipClient>;
type Purchase = Awaited<ReturnType<Chip['getPurchase']>>;
const changeableChipStatuses = new Set(['created', 'sent', 'viewed', 'overdue', 'error', 'blocked']);
let verificationKey: Promise<CryptoKey> | undefined;

function hasDuitNow(purchase: Purchase) {
  return purchase.allowedMethods.some(code => /^(?:dnqr|duit[\s_-]*now)/i.test(code));
}

async function paymentOptions(chip: Chip, amount: number) {
  const { fpx, card, duitnow } = await chip.checkoutMethods(amount);
  const isNotQr = (code: string) => !duitnow.includes(code) && !/^(?:dnqr|duit[\s_-]*now)/i.test(code);
  return { fpx: fpx.filter(isNotQr), card: card.filter(isNotQr) };
}

function canChangePaymentMethod(purchase: Purchase) {
  return changeableChipStatuses.has(purchase.status) || purchase.awaitingDuitNow;
}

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
    orderNumber: order.order_number,
    plan: order.plan,
    name: order.plan_name,
    amount: order.amount_sen / 100,
    quantity: order.quantity,
    boxDescription: order.box_description,
    boxOption: order.box_option,
    padBrands: order.pad_brands,
    renewalFor: order.renewal_for,
    state,
    ...(checkoutUrl && { checkoutUrl }),
    ...(canChangeMethod && { canChangeMethod }),
    ...(order.paid_at && { paidAt: order.paid_at, receiptEmail: order.email || null }),
  };
}

async function sendReceipt(store: Store, order: Order) {
  if (mode !== 'live' || order.receipt_provider !== 'bloomcare' || order.receipt_sent_at || !order.paid_at || !order.order_number) return;
  const now = new Date();
  const claim = { receipt_claimed_at: now.toISOString() };
  const claimed = await store.update(order.id, {
    payment_state: 'eq.paid',
    receipt_provider: 'eq.bloomcare',
    receipt_sent_at: 'is.null',
    or: `(receipt_claimed_at.is.null,receipt_claimed_at.lt.${new Date(now.getTime() - 120000).toISOString()})`,
  }, claim);
  if (!claimed) return;

  const { phone, email } = receiptSupport;
  const trackingPage = new URL('/bloomcare/order-status/', mediecoOrigin);
  trackingPage.searchParams.set('order', order.id);
  trackingPage.searchParams.set('ref', order.order_number);
  const date = receiptPaymentDate(order.paid_at);
  const match = { receipt_claimed_at: `eq.${claim.receipt_claimed_at}`, receipt_sent_at: 'is.null' };
  try {
    const pdf = await createReceiptPdf({
      reference: order.order_number,
      plan: order.plan_name,
      amountSen: order.amount_sen,
      quantity: order.quantity,
      paidDate: date,
      planId: order.plan,
    });
    await mailer.send(order.email, `BloomCare · Resit / Receipt #${order.order_number}`, [
      'Bayaran anda disahkan. / Your payment is confirmed.',
      'BloomCare by Luxuriant Solutions',
      `Nombor tempahan dan resit / Order and receipt number: ${order.order_number}`,
      `Pakej / Plan: ${order.plan_name}`,
      `Jumlah dibayar / Amount paid: RM${(order.amount_sen / 100).toFixed(2)}`,
      `Tarikh bayaran / Payment date (Malaysia): ${date}`,
      order.plan === 'self-split'
        ? 'Bayaran untuk bulan 1–6. Bayar pembaharuan RM168 sebelum penghujung bulan ke-5 melalui Semak Tempahan. / This payment covers months 1–6. Pay the RM168 renewal before the end of month 5 in Check Order.'
        : order.plan === 'self-renewal'
          ? 'Pembaharuan meliputi bulan 7–12. / This renewal covers months 7–12.'
          : 'Satu bayaran untuk 12 bulan penghantaran. / One payment covers 12 months of deliveries.',
      'Resit PDF dilampirkan. / Your PDF receipt is attached.',
      `Semak tempahan / Check order: ${trackingPage.href}`,
      `Khidmat pelanggan / Customer support: ${email} · ${phone}`,
    ].join('\n\n'), { replyTo: email, messageId: `<bloomcare-receipt-${order.id}@medieco.my>`, pdf });
  } catch (error) {
    await store.update(order.id, match, { receipt_claimed_at: null });
    throw error;
  }
  await store.update(order.id, match, { receipt_sent_at: new Date().toISOString() });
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
  const includesQr = hasDuitNow(purchase);
  const canResume = !includesQr && changeableChipStatuses.has(purchase.status);
  const canChange = (includesQr || purchase.allowedMethods.length < 2) && canChangePaymentMethod(purchase);
  return describe(order, state, canResume ? order.checkout_url ?? undefined : undefined, canChange);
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

  const matches = !hasDuitNow(current) && current.allowedMethods.some(code => codes.includes(code));
  if (matches || !canChangePaymentMethod(current)) {
    return reconcile(store, order, current);
  }

  // A different method gets a new checkout only once CHIP says the old
  // purchase is closed, including when CHIP is waiting for a DuitNow scan.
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
  if (order.payment_state !== 'paid') {
    const purchase = await chip.getPurchase({ ...chipOrder(order), purchaseId: event.id });
    if (!paidChipStatuses.has(purchase.status)) return fail('payment_not_confirmed', 409);
    await reconcile(store, order, purchase);
  }
  const paid = order.payment_state === 'paid' ? order : await store.get(order.id);
  if (paid) await sendReceipt(store, paid);
  return json({ ok: true });
}

function memberReturnPage(plan: string | null, order: string | null, next: string | null) {
  const home = new URL('/bloomcare/#pelan', siteOrigin);
  if (next === 'order-status') {
    home.pathname = '/bloomcare/order-status/';
    home.hash = '';
    if (order && uuid.test(order)) home.searchParams.set('order', order);
  } else if (next === 'payment' && order && uuid.test(order)) {
    home.searchParams.set('view', 'payment');
    home.searchParams.set('order', order);
  } else if (planId(plan)) {
    home.searchParams.set('plan', plan);
  }
  return home;
}

Deno.serve(async request => {
  const url = new URL(request.url);
  const route = url.pathname.split('/').filter(Boolean).at(-1);
  if (tracking.match(route)) return await tracking.handle(request, route);
  const available = configPresent();
  if (route === 'checkout-mode' && request.method === 'GET') return json({ available });
  if (route === 'test-session') return fail('not_found', 404);
  if (request.method === 'GET' && (route === 'login' || route === 'callback')) {
    return redirect(memberReturnPage(url.searchParams.get('plan'), url.searchParams.get('order'), url.searchParams.get('next')));
  }
  if (!available) return fail('checkout_unavailable', 503);
  if (request.method === 'POST' && route !== 'chip-callback' && request.headers.get('origin') !== siteOrigin) {
    return fail('origin_not_allowed', 403);
  }

  try {
    const { store, chip } = services ??= createServices();
    if (route === 'chip-callback' && request.method === 'POST') return await receiveCallback(request, store, chip);
    if (request.method === 'POST' && (route === 'member-code' || route === 'member-verify')) {
      const raw = await request.text();
      if (raw.length > 1024) return fail('invalid_member_request', 400);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return fail('invalid_member_request', 400);
      }
      const plan = url.searchParams.get('plan');
      const verificationPage = memberReturnPage(plan, url.searchParams.get('order'), planId(plan) ? null : 'payment');
      if (newPlan(plan) || plan === 'self-renewal') {
        for (const key of ['box_option', 'brand', 'brand2', 'ref', 'renewal_for']) {
          const value = field(url.searchParams.get(key), 60);
          if (value) verificationPage.searchParams.set(key, value);
        }
      }
      const result = route === 'member-code'
        ? await ewn.start(store, body?.email, verificationPage)
        : await ewn.finish(store, request, body?.code);
      if (typeof result === 'string') {
        const statuses = { invalid_email: 400, try_later: 429, invalid_code: 400, not_registered: 404, member_ineligible: 403 };
        return fail(result, statuses[result]);
      }
      return json({ ok: true }, 200, result.cookie);
    }
    if (route === 'logout' && request.method === 'POST') {
      return json({ ok: true }, 200, ewn.clearSession(), tracking.clearAccount());
    }

    const member = await ewn.readSession(request);
    if (!member) return fail('sign_in_required', 401);
    if (route === 'session' && request.method === 'GET') {
      const { name, email, phone, address } = member;
      return json({ name, email, phone, address });
    }
    if (route === 'orders' && request.method === 'GET') {
      const list = await store.list(member.id);
      return json({ orders: list.map(order => describe(order)) });
    }
    if (route === 'methods' && request.method === 'GET') {
      const plan = url.searchParams.get('plan');
      if (!planId(plan)) return fail('invalid_plan', 400);
      const methods = await paymentOptions(chip, plans[plan].price * 100);
      return json({ methods: Object.entries(methods).filter(([, codes]) => codes.length).map(([method]) => method) });
    }
    if (route === 'cart' && request.method === 'POST') {
      const body = await request.json();
      const { id, plan } = body;
      if (plan === 'self-renewal') {
        const parent = field(body.renewalFor, 36);
        if (!uuid.test(parent) || body.termsAccepted !== true) return fail('invalid_cart', 400);
        const renewal = await store.startRenewal(parent, member.id);
        if (!renewal) return fail('renewal_unavailable', 409);
        const order = await store.get(renewal, member.id);
        if (!order) return fail('order_missing', 404);
        const data = describe(order);
        return mode === 'live' ? json(data, 200, await tracking.rememberMember(member.id)) : json(data);
      }
      const name = field(body.name, 120);
      const phone = field(body.phone, 32);
      const address = field(body.address, 480);
      if (typeof id !== 'string' || !uuid.test(id) || !planId(plan) || !name
          || !/^\+?[\d ().-]{7,32}$/.test(phone) || phone.replace(/\D/g, '').length < 7
          || address.length < 10 || body.termsAccepted !== true) {
        return fail('invalid_cart', 400);
      }
      if (!newPlan(plan)) return fail('plan_retired', 409);
      const code = field(body.referralCode, 60);
      if (!/^[a-z0-9-]{2,60}$/i.test(code)) return fail('referral_code_required', 400);
      const referralCode = await store.activeReferral(code);
      if (!referralCode) return fail('invalid_referral_code', 400);
      const box = boxSelection(body.boxOption, body.brand, body.secondBrand);
      if (!box) return fail('invalid_box_selection', 400);
      const selection = {
        referral_code: referralCode, box_option: box.option, pad_brands: box.brands,
        box_description: `Pilihan ${box.option} · ${box.label} · ${box.brandLabel}`,
      };
      await store.insert({
        id, plan, plan_name: plans[plan].name,
        amount_sen: plans[plan].price * 100, quantity: plans[plan].count,
        member_id: member.id, name, email: member.email, phone, address, ...selection,
      });
      const order = await store.get(id, member.id);
      if (!order) return fail('order_missing', 404);
      if (order.plan !== plan) return fail('cart_changed', 409);
      await store.update(order.id, { payment_state: 'eq.draft' }, {
        name, email: member.email, phone, address, ...selection,
      });
      const data = describe(order);
      // Remember read-only order access before the browser leaves for payment.
      return mode === 'live' ? json(data, 200, await tracking.rememberMember(member.id)) : json(data);
    }

    const body = request.method === 'POST' ? await request.json() : null;
    const id = body?.id ?? url.searchParams.get('order');
    if (typeof id !== 'string' || !uuid.test(id)) return fail('order_missing', 404);
    const order = await store.get(id, member.id);
    if (!order) return fail('order_missing', 404);

    if (route === 'status' && request.method === 'GET') {
      const payment = await status(store, chip, order);
      if (payment.state === 'paid' && mode === 'live') {
        const task = (async () => {
          const paid = order.payment_state === 'paid' ? order : await store.get(id, member.id);
          if (paid) await sendReceipt(store, paid);
        })().catch(() => console.error('BloomCare payment receipt delivery failed'));
        const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<void>): void } }).EdgeRuntime;
        if (runtime) runtime.waitUntil(task);
        else await task;
      }
      const delivery = payment.state === 'paid' && mode === 'live' ? await store.delivery(order.renewal_for ?? id) : null;
      const data = { ...payment, delivery, testMode: mode === 'test' };
      return delivery && payment.state === 'paid'
        ? json(data, 200, await tracking.rememberMember(member.id))
        : json(data);
    }
    if (route === 'change-method' && request.method === 'POST') {
      if (order.payment_state !== 'open' || !order.chip_purchase_id) return json(describe(order));
      const details = { ...chipOrder(order), purchaseId: order.chip_purchase_id };
      const current = await chip.getPurchase(details);
      if (!canChangePaymentMethod(current)) return json(await reconcile(store, order, current));
      const cancelled = await chip.cancelPurchase(details);
      return json(await reconcile(store, order, cancelled));
    }
    if (route === 'pay' && request.method === 'POST') {
      const method: unknown = body.method;
      if (method !== undefined && !isChipPaymentMethod(method)) return fail('payment_method_required', 400);
      if (method === 'duitnow') return fail('method_unavailable', 409);
      if (!['open', 'draft'].includes(order.payment_state)) return json(describe(order));
      if (order.payment_state === 'draft') {
        if (!order.plan.startsWith('self-')) return fail('plan_retired', 409);
        if (!order.referral_code || (!order.renewal_for && !await store.activeReferral(order.referral_code))) {
          return fail('invalid_referral_code', 400);
        }
      }
      if (order.payment_state === 'open' && method === undefined) return json(await status(store, chip, order));
      const methods = await paymentOptions(chip, order.amount_sen);
      const requestedCodes = method === 'fpx' || method === 'card' ? methods[method] : undefined;
      const codes = [...new Set(Object.values(methods).flat())];
      if (!codes.length || requestedCodes?.length === 0) return fail('method_unavailable', 409);
      if (order.payment_state === 'open' && requestedCodes) {
        return json(await continueWithMethod(store, chip, order, requestedCodes));
      }
      let reservation = await store.reserve(id);
      if (reservation === 'sold_out') {
        const expired = await store.expiredReservations();
        if (expired.length) {
          await Promise.allSettled(expired.map(checkout => status(store, chip, checkout)));
          reservation = await store.reserve(id);
        }
      }
      if (reservation === 'sold_out') return fail('sold_out', 409);
      if (reservation === 'renewal_due_date_passed') return fail('renewal_unavailable', 409);
      if (reservation === 'test_limit_reached' || reservation === 'receipt_limit_reached') return fail(reservation, 429);
      if (reservation !== 'reserved') {
        const current = await store.get(id, member.id) ?? order;
        return json(requestedCodes
          ? await continueWithMethod(store, chip, current, requestedCodes)
          : await status(store, chip, current));
      }

      const reserved = await store.update(id, {
        payment_state: 'eq.creating', member_id: `eq.${member.id}`,
      }, { receipt_provider: mode === 'live' ? 'bloomcare' : 'chip' }).catch(async error => {
        await store.update(id, { payment_state: 'eq.creating' }, { payment_state: 'draft' });
        throw error;
      });
      if (!reserved || reserved.payment_state !== 'creating') return fail('order_changed', 409);

      let purchase;
      try {
        purchase = await chip.createPurchase({
          ...chipOrder(reserved),
          email: reserved.email,
          sendReceipt: false,
          // Use the brand's default when CHIP does not accept the storefront locale.
          language: body.language === 'en' ? 'en' : undefined,
          due: Math.floor(Date.now() / 1000) + 1800,
          returnUrl: new URL(`/bloomcare/payment/?order=${id}&chip=return`, siteOrigin).href,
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
