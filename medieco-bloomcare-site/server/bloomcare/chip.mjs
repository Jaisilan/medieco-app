import { plans } from '../../website/bloomcare/catalog.js';

const apiUrl = 'https://gate.chip-in.asia/api/v1/';
const currency = 'MYR';
export const paidChipStatuses = new Set(['paid', 'cleared', 'settled']);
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
  if (Number.isSafeInteger(order.amount) && order.amount > 0 && typeof order.productName === 'string'
      && /^[a-z\d_-]{1,128}$/i.test(order.reference ?? '')) {
    return { productName: order.productName, amount: order.amount };
  }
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

// The caller owns order persistence and serializes purchase creation.
export function createChipClient({
  apiKey,
  brandId,
  testMode,
  successCallback,
  fetchImpl = fetch,
}) {
  if (!apiKey?.trim() || !uuid.test(brandId ?? '') || typeof testMode !== 'boolean') {
    throw new Error('The CHIP credentials and payment mode are required.');
  }

  const callback = successCallback ? returnAddress(successCallback) : undefined;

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
      const error = new Error(`CHIP API request failed (HTTP ${response.status}).`);
      error.definiteRejection = [400, 401, 403, 404, 422].includes(response.status);
      throw error;
    }
    return response.json();
  }

  async function availableMethods(amount) {
    const query = new URLSearchParams({ brand_id: brandId, currency, country: 'MY', amount: String(amount) });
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
    if (purchase?.is_test !== testMode) {
      throw new Error('The CHIP purchase mode did not match the configured mode.');
    }
    const checks = {
      id: uuid.test(purchaseId ?? '') && purchase.id === purchaseId,
      brand: purchase.brand_id?.toLowerCase() === brandId.toLowerCase(),
      reference: purchase.reference === order.reference,
      currency: purchase.purchase?.currency === currency,
      total: purchase.purchase?.total === amount,
      status: typeof purchase.status === 'string',
      charged: !paidChipStatuses.has(purchase.status) || (
        purchase.marked_as_paid !== true && purchase.payment?.amount === amount
        && purchase.payment?.currency === currency && purchase.payment?.is_outgoing === false
      ),
    };
    const mismatches = Object.keys(checks).filter((key) => !checks[key]);
    if (mismatches.length) {
      throw new Error(`CHIP purchase verification failed for ${mismatches.join(', ')}.`);
    }

    /** @type {string[]} */
    const allowedMethods = Array.isArray(purchase.payment_method_whitelist)
      ? purchase.payment_method_whitelist.filter(code => typeof code === 'string') : [];
    return {
      purchaseId,
      status: purchase.status,
      allowedMethods,
      awaitingDuitNow: purchase.status === 'pending_execute' && !purchase.payment
        && !purchase.transaction_data?.payment_method
        && allowedMethods.length === 1 && allowedMethods[0] === 'dnqr',
      checkoutUrl: purchase.checkout_url ? hostedCheckout(purchase.checkout_url) : undefined,
      paymentMethod: /^[a-z\d_-]{1,60}$/i.test(purchase.transaction_data?.payment_method ?? '')
        ? purchase.transaction_data.payment_method : 'chip',
    };
  }

  async function lookupPurchase(order, cancel = false) {
    const { amount } = orderDetails(order);
    if (!uuid.test(order.purchaseId ?? '')) {
      throw new Error('A valid CHIP purchase ID is required.');
    }
    const path = `purchases/${order.purchaseId}/`;
    const purchase = cancel ? await request(path + 'cancel/', {}) : await request(path);
    return verify(purchase, order, amount, order.purchaseId);
  }

  return {
    getPublicKey: () => request('public_key/'),
    async listPaymentMethods(amount = 48000) {
      return Object.entries(await availableMethods(amount))
        .filter(([, codes]) => codes.length > 0)
        .map(([method]) => method);
    },

    async checkoutMethods(amount) {
      return availableMethods(amount);
    },

    async createPurchase(order, codes) {
      const { productName, amount } = orderDetails(order);
      const returnToBloomCare = returnAddress(order.returnUrl);
      if (typeof order.email !== 'string' || order.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.email)) {
        throw new Error('The order requires a valid customer email.');
      }
      let whitelist = codes;
      if (!whitelist && order.method !== undefined) {
        if (!isChipPaymentMethod(order.method)) throw new Error('Invalid CHIP payment method.');
        whitelist = (await availableMethods(amount))[order.method];
      }
      if (whitelist?.length === 0) return { unavailable: true };
      const purchase = await request('purchases/', {
        brand_id: brandId,
        reference: order.reference,
        client: { email: order.email },
        purchase: {
          currency,
          products: [{ name: productName, price: amount, quantity: 1 }],
          ...(order.language && { language: order.language }),
          ...(order.due && { due_strict: true }),
        },
        ...(order.due && { due: order.due }),
        ...(callback && { success_callback: callback }),
        ...(whitelist && { payment_method_whitelist: whitelist }),
        send_receipt: order.sendReceipt ?? !testMode,
        success_redirect: returnToBloomCare,
        failure_redirect: returnToBloomCare,
        cancel_redirect: returnToBloomCare,
        pending_redirect: returnToBloomCare,
      });
      const verified = verify(purchase, order, amount);
      if (!verified.checkoutUrl) throw new Error('Missing CHIP checkout address.');
      return verified;
    },

    getPurchase: (order) => lookupPurchase(order),
    cancelPurchase: (order) => lookupPurchase(order, true),
  };
}

export function createChipSandbox({ returnUrl, ...options }) {
  const returnToBloomCare = returnAddress(returnUrl);
  const client = createChipClient({ ...options, testMode: true });
  return {
    listPaymentMethods: client.listPaymentMethods,
    createPurchase: (order) => client.createPurchase({ ...order, returnUrl: returnToBloomCare }, undefined),
    async getPurchase(order) {
      const { purchaseId, status } = await client.getPurchase(order);
      return { purchaseId, status };
    },
  };
}
