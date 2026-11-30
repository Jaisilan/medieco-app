import { plans } from './catalog.js';
import { isOrderId } from './order-demo.js';

const storageKey = 'bloomcare-member-preview';

// These fixtures only drive the preview. A live session and profile must
// come from EWN verification on the server.
export const demoMember = {
  id: 'demo-member',
  name: 'Nur Contoh',
  phone: '012-345 6789',
  email: 'nur@example.com',
  address: '12, Jalan Contoh, 50000 Kuala Lumpur',
};

export function readSession() {
  try {
    const session = JSON.parse(sessionStorage.getItem(storageKey));
    if (session?.memberId !== demoMember.id) return null;
    if (session.step === 'tracking') return session;
    if (!Object.hasOwn(plans, session.plan)) return null;
    if (session.step === 'cart' || (session.step === 'payment' && isOrderId(session.orderId))) return session;
    if (['payment', 'paid', 'awaiting-call'].includes(session.step)) {
      return { memberId: demoMember.id, plan: session.plan, step: 'cart' };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSession(plan, step, { orderId, deliveryAddress } = {}) {
  sessionStorage.setItem(storageKey, JSON.stringify({ memberId: demoMember.id, plan, step, orderId, deliveryAddress }));
}

export function clearSession() {
  sessionStorage.removeItem(storageKey);
}

export function checkoutPath(page, plan) {
  const path = page ? `/bloomcare/${page}/` : '/bloomcare/';
  const query = Object.hasOwn(plans, plan) ? `?plan=${encodeURIComponent(plan)}` : '';
  return `${path}${query}${page ? '' : '#pelan'}`;
}
