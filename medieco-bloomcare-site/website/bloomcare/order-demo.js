import { plans } from './catalog.js';

const prefix = 'bloomcare-demo-order:';

export const milestones = [
  'Bayaran selesai',
  'Butiran disahkan',
  'Dibungkus',
  'Dalam penghantaran',
  'Telah diterima',
];

export function isOrderId(value) {
  return typeof value === 'string' && /^BC-[A-F0-9]{16}$/.test(value);
}

export function newOrderId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'BC-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function orderPath(id) {
  return '/bloomcare/order-status/' + (isOrderId(id) ? `?order=${id}` : '');
}

export function orderSignInPath(id) {
  return '/bloomcare/?view=orders' + (isOrderId(id) ? `&order=${id}` : '');
}

export function readOrder(id) {
  if (!isOrderId(id)) return null;
  try {
    const order = JSON.parse(localStorage.getItem(prefix + id));
    if (order?.id === id
      && Object.hasOwn(plans, order.plan)
      && Array.isArray(order.events)
      && order.events.length > 0
      && order.events.length <= milestones.length
      && order.events.every((time) => Number.isFinite(time) && Number.isFinite(new Date(time).getTime()))) {
      return order;
    }
  } catch {
    // Storage can be unavailable in some browsers.
  }
  return null;
}

export function listOrders() {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .map((key) => readOrder(key.slice(prefix.length)))
      .filter(Boolean)
      .sort((a, b) => b.events[0] - a.events[0]);
  } catch {
    return [];
  }
}

export function recordPayment(id, plan, method) {
  const existing = readOrder(id);
  if (existing) return existing;
  const order = { id, plan, events: [Date.now()], ...(method && { method }) };
  localStorage.setItem(prefix + id, JSON.stringify(order));
  return order;
}

export function advanceDelivery(id, eventCount) {
  const order = readOrder(id);
  if (!order || order.events.length !== eventCount || eventCount >= milestones.length) return;
  order.events.push(Date.now());
  localStorage.setItem(prefix + id, JSON.stringify(order));
}
