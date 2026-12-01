import { api, el, isOrder, path, publicReference, setupLogout } from './commerce.js';

const requestedOrder = new URLSearchParams(window.location.search).get('order');
const statusLabels = [
  'Bayaran selesai',
  'Butiran disahkan dan sedang dibungkus',
  'Dalam penghantaran',
  'Penghantaran selesai',
];
const dates = Object.fromEntries(['ms', 'en'].map((language) => [
  language, new Intl.DateTimeFormat(`${language}-MY`, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
  }),
]));

let currentOrder;

function carrierUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function showTimeline(order) {
  const delivery = order.delivery ?? {};
  const courier = delivery.tracking_number;
  const milestone = delivery.order_status === 'delivered' ? 3 :
    courier || delivery.shipped_at ? 2 : delivery.order_status === 'processing' ? 1 : 0;
  const timeline = el('tracking-steps');
  timeline.replaceChildren();
  for (const [index, label] of statusLabels.entries()) {
    const item = document.createElement('li');
    const heading = document.createElement('h3');
    const date = [order.paidAt, null, delivery.shipped_at, delivery.delivered_at][index];
    heading.textContent = label;
    item.append(heading);
    if (index <= milestone) {
      if (date) {
        const time = document.createElement('time');
        time.dateTime = date;
        time.dataset.date = date;
        item.append(time);
      }
      item.classList.add('reached');
    }
    if (index === milestone) item.setAttribute('aria-current', 'step');
    if (index === 0 && !order.review) item.append(el('shipping-note').content.cloneNode(true));
    timeline.append(item);
  }
  el('tracking-current').textContent = delivery.order_status === 'cancelled'
    ? 'Tempahan dibatalkan' : statusLabels[milestone];
  el('tracking-number').hidden = !courier;
  const reference = el('courier-reference');
  reference.textContent = [delivery.courier_name, courier].filter(Boolean).join(' · ');
  const url = carrierUrl(delivery.tracking_url);
  if (url && courier) {
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'textlink';
    link.textContent = 'Lihat penjejakan kurier';
    reference.append(document.createElement('br'), link);
  }
  localizeDates();
}

function localizeDates() {
  const format = dates[document.documentElement.lang] ?? dates.ms;
  for (const time of document.querySelectorAll('time[data-date]')) {
    time.textContent = format.format(new Date(time.dataset.date));
  }
}

function showOtherOrders(orders) {
  const list = el('tracking-orders-list');
  list.replaceChildren();
  for (const order of orders) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    const name = document.createElement('span');
    link.href = path('order-status', { order: order.id });
    link.className = 'textlink';
    name.textContent = order.name;
    link.append(name, ` · ${publicReference(order.id)}`);
    row.append(link);
    list.append(row);
  }
  el('tracking-orders').hidden = orders.length === 0;
}

async function render() {
  const alert = el('checkout-alert');
  try {
    if (requestedOrder && !isOrder(requestedOrder)) throw Object.assign(new Error(), { status: 404 });
    const { orders, review } = await api('orders');
    el('review-badge').hidden = !review;
    setupLogout(el('tracking-sign-out'));
    const id = requestedOrder ?? orders[0]?.id;
    currentOrder = id ? await api('status', { order: id }) : null;
    if (currentOrder?.state === 'paid') {
      el('tracking-title').textContent = currentOrder.name;
      el('tracking-ref').textContent = currentOrder.delivery?.order_number ?? publicReference(id);
      showTimeline(currentOrder);
      el('tracking-receipt').href = path('payment', { order: id });
      el('tracking-order').hidden = false;
    } else {
      el('tracking-empty').hidden = false;
    }
    showOtherOrders(orders.filter(order => order.id !== currentOrder?.id));
    alert.hidden = true;
  } catch (error) {
    if (error.status === 401) {
      const query = { view: 'orders', ...(requestedOrder && { order: requestedOrder }) };
      window.location.replace(path('', query));
    } else {
      alert.textContent = error.status === 404 ? 'Tempahan tidak ditemui.'
        : 'Tempahan tidak dapat dimuatkan. Sila cuba lagi.';
    }
  }
}

render();
document.addEventListener('bloomcare:language', localizeDates);
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});
