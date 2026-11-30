import { plans } from './catalog.js';
import { clearSession, readSession } from './checkout-session.js';
import { advanceDelivery, listOrders, milestones, orderPath, orderSignInPath, readOrder } from './order-demo.js';

const requestedOrder = new URLSearchParams(window.location.search).get('order');
const el = (id) => document.getElementById(id);
const signOut = el('tracking-sign-out');
const advance = el('tracking-advance');
const timeFormats = Object.fromEntries(['ms', 'en'].map((code) => [
  code, new Intl.DateTimeFormat(`${code}-MY`, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
  }),
]));
let currentOrder;

function showTimeline(order) {
  const timeline = el('tracking-steps');
  const current = order.events.length - 1;
  timeline.replaceChildren();
  for (const [index, label] of milestones.entries()) {
    const item = document.createElement('li');
    const heading = document.createElement('h3');
    heading.textContent = label;
    item.append(heading);
    if (index <= current) {
      const time = document.createElement('time');
      time.dateTime = new Date(order.events[index]).toISOString();
      time.textContent = (timeFormats[document.documentElement.lang] ?? timeFormats.ms).format(order.events[index]);
      item.append(time);
      item.classList.add('reached');
    }
    if (index === current) item.setAttribute('aria-current', 'step');
    if (index === 0) item.append(el('shipping-note').content.cloneNode(true));
    timeline.append(item);
  }

  el('tracking-current').textContent = milestones[current];
  el('tracking-number').hidden = current < milestones.indexOf('Dalam penghantaran');
  el('courier-reference').textContent = `DEMO-${order.id.slice(-8)}`;
  const done = order.events.length === milestones.length;
  advance.disabled = done;
  advance.textContent = done ? 'Penghantaran selesai' : milestones[order.events.length];
}

function showOtherOrders(orders) {
  const list = el('tracking-orders-list');
  list.replaceChildren();
  for (const order of orders) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = orderPath(order.id);
    link.className = 'textlink';
    link.append(plans[order.plan].name, ` · ${order.id}`);
    row.append(link);
    list.append(row);
  }
  el('tracking-orders').hidden = orders.length === 0;
}

function render() {
  const session = readSession();
  const trackingPanel = el('tracking-order');
  const empty = el('tracking-empty');
  trackingPanel.hidden = true;
  empty.hidden = true;
  signOut.hidden = !session;
  if (!session) {
    window.location.replace(orderSignInPath(requestedOrder));
    return;
  }

  const orders = listOrders();
  currentOrder = requestedOrder ? readOrder(requestedOrder) : orders[0];
  if (!currentOrder) {
    if (requestedOrder) {
      el('tracking-empty-heading').textContent = 'Tempahan contoh tidak ditemui';
      el('tracking-empty-message').textContent = 'Tempahan contoh hanya tersedia dalam pelayar yang digunakan semasa bayaran.';
      if (orders.length) {
        const link = el('tracking-empty-link');
        link.textContent = 'Lihat tempahan contoh';
        link.href = orderPath();
      }
    }
    empty.hidden = false;
  } else {
    el('tracking-title').textContent = plans[currentOrder.plan].name;
    el('tracking-ref').textContent = currentOrder.id;
    showTimeline(currentOrder);
    trackingPanel.hidden = false;
  }
  showOtherOrders(orders.filter((order) => order.id !== currentOrder?.id));
}

advance.addEventListener('click', () => {
  if (!currentOrder) return;
  try {
    advanceDelivery(currentOrder.id, currentOrder.events.length);
    el('tracking-error').hidden = true;
    render();
  } catch {
    el('tracking-error').hidden = false;
  }
});

signOut.addEventListener('click', () => {
  clearSession();
  window.location.replace('../');
});

render();
document.addEventListener('bloomcare:language', render);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) render();
});
