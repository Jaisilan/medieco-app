const functionUrl = 'https://glbgrkalikmhnzmejvhi.supabase.co/functions/v1/bloomcare-chip-sandbox';
const accessKey = 'bloomcare-chip-sandbox-access';
const attemptPrefix = 'bloomcare-chip-attempt:';

export function hasChipSandboxAccess() {
  return Boolean(sessionStorage.getItem(accessKey));
}

export function readChipAttempt(orderId) {
  try {
    return JSON.parse(sessionStorage.getItem(attemptPrefix + orderId));
  } catch {
    return null;
  }
}

async function request(action, session, { purchaseId, method } = {}) {
  const response = await fetch(functionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-BloomCare-Sandbox-Access': sessionStorage.getItem(accessKey),
    },
    body: JSON.stringify({ action, planId: session.plan, reference: session.orderId, purchaseId, method }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('CHIP sandbox unavailable');
  return response.json();
}

export async function chipPaymentMethods(session) {
  const { methods } = await request('methods', session);
  if (!Array.isArray(methods)) throw new Error('CHIP payment methods unavailable');
  return methods;
}

export async function startChipCheckout(session, method) {
  const existing = readChipAttempt(session.orderId);
  if (existing) {
    window.location.assign(existing.checkoutUrl);
    return;
  }

  const attempt = await request('create', session, { method });
  sessionStorage.setItem(attemptPrefix + session.orderId, JSON.stringify({ ...attempt, method }));
  window.location.assign(attempt.checkoutUrl);
}

export async function chipPaymentStatus(session, attempt) {
  const receipt = await request('status', session, { purchaseId: attempt.purchaseId });
  return receipt.status;
}
