import { plans } from '../../website/bloomcare/catalog.js';

const apiUrl = 'https://gate.chip-in.asia/api/v1/';
const currency = 'MYR';
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const methodGroups = {
  duitnow: (code, name) => /duit[\s_-]*now/i.test(code + ' ' + name),
  fpx: (code, name) => /\bfpx\b/i.test(name) || /^fpx(?:$|[_-])/i.test(code),
  card: (code, _name, cards) => cards.includes(code) || /^(card|visa|mastercard)$/i.test(code),
};

export function isChipPaymentMethod(value) {
  return typeof value === 'string' && Object.hasOwn(methodGroups, value);
}

function orderDetails(order) {
  if (!Object.hasOwn(plans, order.planId) || !/^[a-z\d_-]{1,128}$/i.test(order.reference ?? '')) {
    throw new Error('A valid BloomCare plan and order reference are required.');
  }
  const plan = plans[order.planId];
  return { productName: `BloomCare · ${plan.name}`, amount: plan.price * 100 };
}

function returnAddress(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('CHIP requires a secure BloomCare return URL.');
  }
  return url.href;
}

function hostedCheckout(value) {
  const url = new URL(value);
  if (url.origin !== 'https://gate.chip-in.asia' || url.username || url.password) {
    throw new Error('CHIP returned an unexpected checkout address.');
  }
  return url.href;
}

/**
 * Server-side adapter for CHIP test purchases. Call with an order loaded by
 * the server. The application is responsible for storing the purchase ID and
 * coordinating creation so retries for one order reuse its existing purchase.
 */
export function createChipSandbox({
  returnUrl,
  apiKey,
  brandId,
  fetchImpl = fetch,
}) {
  if (!apiKey?.trim() || !uuid.test(brandId ?? '')) {
    throw new Error('The CHIP test key and Brand ID are required.');
  }

  const returnToBloomCare = returnAddress(returnUrl);

  async function request(path, body) {
    const response = await fetchImpl(new URL(path, apiUrl), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(`CHIP API request failed (HTTP ${response.status}).`);
    }
    return response.json();
  }

  async function availableMethods() {
    const query = new URLSearchParams({ brand_id: brandId, currency, country: 'MY' });
    const result = await request(`payment_methods/?${query}`);
    if (!Array.isArray(result.available_payment_methods)) {
      throw new Error('CHIP did not return a payment method list.');
    }
    const codes = [...new Set(result.available_payment_methods.filter((code) => typeof code === 'string'))];
    const cards = Array.isArray(result.card_methods) ? result.card_methods : [];
    return Object.fromEntries(Object.entries(methodGroups).map(([method, matches]) => [
      method,
      codes.filter((code) => matches(code, result.names?.[code] ?? '', cards)),
    ]));
  }

  function verify(purchase, order, amount, purchaseId = purchase?.id) {
    if (purchase?.is_test !== true) {
      throw new Error('CHIP did not confirm this purchase as test mode.');
    }
    const checks = {
      id: uuid.test(purchaseId ?? '') && purchase.id === purchaseId,
      brand: purchase.brand_id?.toLowerCase() === brandId.toLowerCase(),
      reference: purchase.reference === order.reference,
      currency: purchase.purchase?.currency === currency,
      total: purchase.purchase?.total === amount,
      status: typeof purchase.status === 'string',
    };
    const mismatches = Object.keys(checks).filter((key) => !checks[key]);
    if (mismatches.length) {
      throw new Error(`CHIP purchase verification failed for ${mismatches.join(', ')}.`);
    }

    return { purchaseId, status: purchase.status };
  }

  return {
    async listPaymentMethods() {
      return Object.entries(await availableMethods())
        .filter(([, codes]) => codes.length > 0)
        .map(([method]) => method);
    },

    async createPurchase(order) {
      const { productName, amount } = orderDetails(order);
      if (typeof order.email !== 'string' || order.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.email)) {
        throw new Error('The test order requires a valid customer email.');
      }
      let whitelist;
      if (order.method !== undefined) {
        if (!isChipPaymentMethod(order.method)) throw new Error('Invalid CHIP payment method.');
        whitelist = (await availableMethods())[order.method];
        if (whitelist.length === 0) return { unavailable: true };
      }
      const purchase = await request('purchases/', {
        brand_id: brandId,
        reference: order.reference,
        client: { email: order.email },
        purchase: { currency, products: [{ name: productName, price: amount, quantity: 1 }] },
        ...(whitelist && { payment_method_whitelist: whitelist }),
        send_receipt: false,
        success_redirect: returnToBloomCare,
        failure_redirect: returnToBloomCare,
        cancel_redirect: returnToBloomCare,
        pending_redirect: returnToBloomCare,
      });
      return {
        ...verify(purchase, order, amount),
        checkoutUrl: hostedCheckout(purchase.checkout_url),
      };
    },

    async getPurchase(order) {
      const { amount } = orderDetails(order);
      if (!uuid.test(order.purchaseId ?? '')) {
        throw new Error('A valid CHIP purchase ID is required.');
      }
      const purchase = await request(`purchases/${order.purchaseId}/`);
      return verify(purchase, order, amount, order.purchaseId);
    },
  };
}
