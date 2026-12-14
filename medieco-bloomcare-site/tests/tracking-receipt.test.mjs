import test from 'node:test';
import assert from 'node:assert/strict';
import { createTracking } from '../supabase/functions/bloomcare-commerce/tracking.ts';

test('email-scoped link opens only its paid order receipt and cannot be reused', async () => {
  const actualFetch = globalThis.fetch;
  const origin = 'https://bloomcare.test';
  const order = { id: 'aaaaaaaa-0000-4000-8000-000000000000', order_number: 'BC-100123',
    plan_name: 'Fixture plan', payment_state: 'paid', paid_at: '2026-12-14T03:00:00Z',
    amount_sen: 48000, email: 'paid@example.test' };
  const otherId = 'bbbbbbbb-0000-4000-8000-000000000000';
  let proof;
  let link;
  globalThis.fetch = async (target, init) => {
    const url = new URL(target); assert.equal(url.origin, 'https://database.test');
    const route = url.pathname.split('/').pop();
    if (route === 'bloomcare_issue_tracking_link') {
      const body = JSON.parse(init.body);
      if (body.order_reference !== order.order_number || body.receipt_email !== order.email) return Response.json(null);
      proof = body.link_hash;
      return Response.json(order.email);
    }
    if (route === 'bloomcare_claim_tracking_link') {
      const body = JSON.parse(init.body);
      if (!proof || proof !== body.link_hash) return Response.json(null);
      proof = undefined;
      return Response.json(order.id);
    }
    if (route === 'bloomcare_checkouts') {
      assert.equal(url.searchParams.get('mode'), 'eq.live');
      return Response.json(url.searchParams.get('id') === 'eq.' + order.id ? [order] : []);
    }
    if (route === 'orders') return Response.json([{ order_number: order.order_number }]);
    if (route === 'bloomcare_shipments') return Response.json([]);
    assert.fail(route);
  };
  try {
    const service = createTracking({
      siteOrigin: origin, storeUrl: 'https://database.test', serviceKey: 'synthetic-test-key',
      readMember: async () => null, clearMember: () => '__Secure-bloomcare-session=; Path=/',
      mailer: { available: true, send: async (recipient, _subject, body) => {
        assert.equal(recipient, order.email);
        link = body.split('\n').find(line => line.startsWith(origin));
      } },
    });
    const request = (route, { body, cookie, query = '' } = {}) => service.handle(new Request(
      origin + '/' + route + query, { ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: { origin, ...(cookie && { cookie }) } }), route);
    assert.equal((await request('tracking-order', { query: '?order=' + order.id })).status, 401);
    assert.equal((await request('tracking-request', { body: { reference: order.order_number, email: 'other@example.test' } })).status, 202);
    assert.equal(link, undefined);
    assert.equal((await request('tracking-request', { body: { reference: '100123', email: order.email } })).status, 202);
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get('token');
    const claim = await request('tracking-claim', { body: { token } });
    assert.equal(claim.status, 200);
    const cookie = claim.headers.getSetCookie()[0].split(';')[0];
    const status = await request('tracking-order', { cookie, query: '?order=' + order.id });
    assert.equal(status.headers.get('cache-control'), 'private, no-store');
    const data = await status.json();
    assert.deepEqual(data.receipt, { reference: order.order_number, paidAt: order.paid_at, amountSen: 48000 });
    assert(!JSON.stringify(data).includes(order.email));
    assert.equal((await request('tracking-order', { cookie, query: '?order=' + otherId })).status, 404);
    assert.equal((await request('tracking-claim', { body: { token } })).status, 410);
  } finally {
    globalThis.fetch = actualFetch;
  }
});
