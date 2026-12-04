import { createCookies } from './cookies.ts';
import { createStore } from './store.ts';

const encoder = new TextEncoder();
const cookieName = '__Secure-bloomcare-tracking';
const tokenPattern = /^[a-f0-9]{64}$/;
const orderIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const trackingRoutes = new Map([
  ['tracking-config', 'GET'],
  ['tracking-request', 'POST'],
  ['tracking-claim', 'POST'],
  ['tracking-order', 'GET'],
  ['tracking-logout', 'POST'],
]);

function json(data: object, status = 200, cookie?: string) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      ...(cookie && { 'Set-Cookie': cookie }),
    },
  });
}

const fail = (error: string, status: number) => json({ error }, status);

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function tokenHash(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

async function trackingCookieKey(serviceKey: string) {
  const secret = await crypto.subtle.importKey('raw', encoder.encode(serviceKey), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode('medieco-bloomcare'),
    info: encoder.encode('order-tracking'),
  }, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function readFields(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (raw.length > 1024) return {};
  const body = JSON.parse(raw);
  return body !== null && typeof body === 'object' ? body : {};
}

export function createTracking({
  siteOrigin, storeUrl, serviceKey, sendKey, sender,
}: Record<'siteOrigin' | 'storeUrl' | 'serviceKey' | 'sendKey' | 'sender', string>) {
  const store = storeUrl && serviceKey ? createStore(storeUrl, serviceKey, 'live') : null;
  const available = Boolean(store && sendKey && sender);
  let cookies: ReturnType<typeof createCookies> | undefined;

  async function sendLink(trackingStore: NonNullable<typeof store>, reference: string, email: string) {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    const recipient = await trackingStore.issueTrackingLink(reference, email, await tokenHash(token));
    if (!recipient) return;
    const link = new URL('/bloomcare/order-status/', siteOrigin);
    link.hash = new URLSearchParams({ token }).toString();
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${sendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: sender,
        to: [recipient.trim()],
        subject: `BloomCare · Semak tempahan / Check order · ${reference}`,
        text: [
          'Semak status tempahan BloomCare anda. Pautan ini boleh digunakan sekali dalam masa 15 minit.',
          'Check your BloomCare order status. You can use this link once within 15 minutes.',
          link.href,
          'Jika anda tidak meminta pautan ini, abaikan e-mel ini. / If you did not request this link, you can ignore this email.',
        ].join('\n\n'),
      }),
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('Tracking email request failed');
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
        const input = typeof reference === 'string' ? reference.trim().toUpperCase() : '';
        const code = orderIdPattern.test(input) ? 'BC-' + input.replaceAll('-', '').slice(0, 16) : input;
        const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!/^BC-[A-F0-9]{16}$/.test(code) || address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
          return fail('invalid_tracking_details', 400);
        }
        const task = sendLink(store, code, address).catch(() => console.error('BloomCare tracking link delivery failed'));
        const runtime = (globalThis as typeof globalThis & { EdgeRuntime?: { waitUntil(task: Promise<void>): void } }).EdgeRuntime;
        if (runtime) runtime.waitUntil(task);
        else await task;
        return json({ accepted: true }, 202);
      }

      cookies ??= createCookies(trackingCookieKey(serviceKey));
      if (route === 'tracking-claim') {
        const { token } = await readFields(request);
        if (typeof token !== 'string' || !tokenPattern.test(token)) return fail('invalid_tracking_link', 410);
        const checkoutId = await store.claimTrackingLink(await tokenHash(token));
        if (!checkoutId) return fail('invalid_tracking_link', 410);
        return json({ authorized: true }, 200, await cookies.issue(cookieName, { checkoutId }, 1800));
      }
      if (route === 'tracking-logout') return json({ ok: true }, 200, cookies.clear(cookieName));

      const session = await cookies.read<{ checkoutId: string }>(request, cookieName);
      if (!session) return fail('tracking_session_required', 401);
      const checkout = await store.get(session.checkoutId);
      if (checkout?.payment_state !== 'paid') return fail('tracking_session_required', 401);
      const delivery = await store.delivery(checkout.id);
      if (!delivery) return fail('tracking_session_required', 401);
      return json({ id: checkout.id, name: checkout.plan_name, paidAt: checkout.paid_at, delivery });
    } catch (error) {
      if (error instanceof SyntaxError) return fail('invalid_tracking_details', 400);
      console.error('BloomCare tracking request failed');
      return fail('tracking_unavailable', 503);
    }
  }

  return {
    match: (route: string | undefined): route is string => Boolean(route && trackingRoutes.has(route)),
    handle,
  };
}
