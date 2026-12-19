import { createCookies } from './cookies.ts';
import { createEmailCode, normalizeEmail } from './email-code.ts';
import type { Mailer } from './mail.ts';
import { createReceiptPdf, receiptPaymentDate } from './receipt-pdf.ts';
import { createStore } from './store.ts';

const encoder = new TextEncoder();
const cookieName = '__Secure-bloomcare-tracking';
const codeCookie = '__Secure-bloomcare-login';
const accountLifetime = 7 * 24 * 60 * 60;
type Account = { memberId: string } | { email: string };
type TrackingSession = Account | { checkoutId: string };
type VerifiedMember = { id: string };
const tokenPattern = /^[a-f0-9]{64}$/;
const orderIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const trackingRoutes = new Map([
  ['tracking-config', 'GET'],
  ['tracking-request', 'POST'],
  ['tracking-claim', 'POST'],
  ['tracking-order', 'GET'],
  ['tracking-logout', 'POST'],
]);

function json(data: object, status = 200, ...cookies: string[]) {
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return Response.json(data, {
    status,
    headers,
  });
}

const fail = (error: string, status: number) => json({ error }, status);

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function tokenHash(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

async function deriveKey(serviceKey: string, purpose: string, key: AesKeyGenParams | HmacKeyGenParams, usage: KeyUsage[]) {
  const secret = await crypto.subtle.importKey('raw', encoder.encode(serviceKey), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode('medieco-bloomcare'),
    info: encoder.encode(purpose),
  }, secret, key, false, usage);
}

async function readFields(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (raw.length > 1024) return {};
  const body = JSON.parse(raw);
  return body !== null && typeof body === 'object' ? body : {};
}

export function createTracking({
  siteOrigin, storeUrl, serviceKey, mailer, readMember, clearMember,
}: Record<'siteOrigin' | 'storeUrl' | 'serviceKey', string> & {
  mailer: Mailer;
  readMember: (request: Request) => Promise<VerifiedMember | null>;
  clearMember: () => string;
}) {
  const store = storeUrl && serviceKey ? createStore(storeUrl, serviceKey, 'live') : null;
  const available = Boolean(store && mailer.available);
  let cookies: ReturnType<typeof createCookies> | undefined;
  function cookieJar() {
    return cookies ??= createCookies(deriveKey(serviceKey, 'order-tracking',
      { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']));
  }
  const codes = createEmailCode(codeCookie, cookieJar,
    () => deriveKey(serviceKey, 'order-sign-in', { name: 'HMAC', hash: 'SHA-256' }, ['sign']));
  const rememberAccount = (account: Account) => cookieJar().issue(cookieName, account, accountLifetime);
  const clearAccount = () => cookieJar().clear(cookieName);

  async function sendLink(trackingStore: NonNullable<typeof store>, reference: string, email: string) {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    const recipient = await trackingStore.issueTrackingLink(reference, email, await tokenHash(token));
    if (!recipient) return;
    const link = new URL('/bloomcare/order-status/', siteOrigin);
    link.hash = new URLSearchParams({ token }).toString();
    await mailer.send(recipient.trim(), `BloomCare · Semak tempahan / Check order · ${reference}`, [
      'Semak status tempahan BloomCare anda. Pautan ini boleh digunakan sekali dalam masa 15 minit.',
      'Check your BloomCare order status. You can use this link once within 15 minutes.',
      link.href,
      'Jika anda tidak meminta pautan ini, abaikan e-mel ini. / If you did not request this link, you can ignore this email.',
    ].join('\n\n'));
  }

  async function handle(request: Request, route: string) {
    if (request.method !== trackingRoutes.get(route)) return fail('method_not_allowed', 405);
    if (request.method === 'POST' && request.headers.get('origin') !== siteOrigin) {
      return fail('origin_not_allowed', 403);
    }
    if (route === 'tracking-config') return json({ available });
    if (!store) return fail('tracking_unavailable', 503);

    try {
      if (route === 'tracking-request') {
        if (!available) return fail('tracking_unavailable', 503);
        const { reference, email } = await readFields(request);
        // Order sign-in is separate from checkout and requires no order reference.
        if (reference === undefined) {
          const challenge = await codes.issue(store, email);
          if (typeof challenge === 'string') return fail(challenge, challenge === 'try_later' ? 429 : 400);
          await mailer.send(challenge.email, 'BloomCare · Kod Semak Tempahan / Order sign-in code', [
            'Masukkan kod ini pada halaman Semak Tempahan. / Enter this code on the Check Order page.',
            challenge.code,
            'Kod ini sah selama 10 minit. / This code expires in 10 minutes.',
            'Jika anda tidak meminta kod ini, abaikan e-mel ini. / If you did not request this code, ignore this email.',
          ].join('\n\n'));
          return json({ accepted: true }, 202, challenge.cookie);
        }
        const entered = typeof reference === 'string' ? reference.trim().toUpperCase() : '';
        const input = /^\d{6}$/.test(entered) ? 'BC-' + entered : entered;
        const address = normalizeEmail(email);
        if ((!/^(?:(?:BC-)?\d{6}|BC-[A-F0-9]{16})$/.test(input) && !orderIdPattern.test(input))
            || address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
          return fail('invalid_tracking_details', 400);
        }
        const task = sendLink(store, input, address).catch(() => console.error('BloomCare tracking link delivery failed'));
        const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<void>): void } }).EdgeRuntime;
        if (runtime) runtime.waitUntil(task);
        else await task;
        return json({ accepted: true }, 202);
      }

      if (route === 'tracking-claim') {
        const { token, code } = await readFields(request);
        if (code !== undefined && token === undefined) {
          const email = await codes.claim(store, request, code);
          if (!email) return fail('invalid_code', 400);
          return json({ authorized: true }, 200, await rememberAccount({ email }),
            cookieJar().clear(codeCookie), clearMember());
        }
        if (typeof token !== 'string' || !tokenPattern.test(token)) return fail('invalid_tracking_link', 410);
        const checkoutId = await store.claimTrackingLink(await tokenHash(token));
        if (!checkoutId) return fail('invalid_tracking_link', 410);
        return json({ authorized: true }, 200, await cookieJar().issue(cookieName, { checkoutId }, 1800));
      }
      if (route === 'tracking-logout') return json({ ok: true }, 200, clearAccount(), clearMember(), cookieJar().clear(codeCookie));

      const query = new URL(request.url).searchParams;
      const downloadReceipt = query.get('format') === 'pdf';
      const session = await cookieJar().read<TrackingSession>(request, cookieName);
      const member = await readMember(request);
      let orders;
      if (session && 'checkoutId' in session) {
        const checkout = await store.get(session.checkoutId);
        if (checkout?.payment_state !== 'paid') return fail('tracking_session_required', 401);
        orders = [checkout];
      } else if (member) {
        orders = await store.list(member.id);
      } else if (session && 'memberId' in session) {
        orders = await store.list(session.memberId);
      } else if (session && 'email' in session) {
        orders = await store.listForEmail(session.email);
      } else {
        return fail('tracking_session_required', 401);
      }
      const requestedOrder = query.get('order');
      const requestedReference = downloadReceipt ? query.get('ref')?.trim().toUpperCase() : undefined;
      const checkout = requestedOrder
        ? orders.find(order => order.id === requestedOrder)
        : requestedReference
          ? orders.find(order => (order.order_number || 'BC-' + order.id.replaceAll('-', '').slice(0, 16).toUpperCase())
            === requestedReference)
          : orders[0];
      if (!checkout) return fail('no_paid_orders', 404);
      const delivery = await store.delivery(checkout.renewal_for ?? checkout.id);
      if (!delivery) return fail('tracking_unavailable', 503);
      const reference = checkout.order_number || delivery.order_number;
      const receipt = checkout.payment_state === 'paid' && checkout.paid_at
        && typeof reference === 'string' && /^(?:(?:BC-)?\d{6}|BC-[A-F0-9]{16})$/.test(reference)
        && Number.isSafeInteger(checkout.amount_sen) && checkout.amount_sen > 0
        ? { reference, paidAt: checkout.paid_at, amountSen: checkout.amount_sen } : null;
      if (downloadReceipt) {
        if (!receipt) return fail('receipt_unavailable', 404);
        const pdf = await createReceiptPdf({
          reference: receipt.reference,
          plan: checkout.plan_name,
          amountSen: receipt.amountSen,
          quantity: checkout.quantity,
          paidDate: receiptPaymentDate(receipt.paidAt),
          planId: checkout.plan,
        });
        return new Response(new Uint8Array(pdf.bytes), { headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${pdf.filename}"`,
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        } });
      }
      const summary = (order: typeof checkout) => ({
        id: order.id, name: order.plan_name, orderNumber: order.order_number, paidAt: order.paid_at,
      });
      let renewal;
      if (checkout.plan === 'self-split' && checkout.paid_at) {
        const [dueDate, paid] = await Promise.all([
          store.renewalDeadline(checkout.paid_at), store.paidRenewal(checkout.id),
        ]);
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
        renewal = { dueDate, paid: Boolean(paid), orderId: paid?.id,
          available: !paid && today < dueDate && delivery.order_status !== 'cancelled' };
      }
      const data = { ...summary(checkout), delivery, renewal, orders: orders.map(summary),
        canViewReceipt: Boolean(member && !(session && 'checkoutId' in session)),
        ...(receipt && { receipt }) };
      return member && !session ? json(data, 200, await rememberAccount({ memberId: member.id })) : json(data);
    } catch (error) {
      if (error instanceof SyntaxError) return fail('invalid_tracking_details', 400);
      console.error('BloomCare tracking request failed');
      return fail('tracking_unavailable', 503);
    }
  }

  return {
    match: (route: string | undefined): route is string => Boolean(route && trackingRoutes.has(route)),
    handle,
    rememberMember: (memberId: string) => rememberAccount({ memberId }),
    clearAccount,
  };
}
