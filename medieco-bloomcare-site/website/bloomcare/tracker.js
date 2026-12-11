import { api, el, isOrder, path, publicReference, setupLogout } from './commerce.js';

const query = new URLSearchParams(window.location.search);
const requestedOrder = query.get('order');
const requestedReference = query.get('ref') ?? '';
const milestones = [
  ['paid', 'Bayaran selesai'],
  ['awaiting_contact', 'Menunggu panggilan BloomCare'],
  ['contacted', 'Butiran disahkan'],
  ['packing', 'Sedang dibungkus'],
  ['packed', 'Dibungkus'],
  ['shipped', 'Dalam penghantaran'],
  ['delivered', 'Penghantaran selesai'],
];
const dates = Object.fromEntries(['ms', 'en'].map((language) => [
  language, new Intl.DateTimeFormat(`${language}-MY`, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
  }),
]));

const shipmentStates = {
  scheduled: ['Dijadualkan', 'Scheduled'],
  packing: ['Sedang dibungkus', 'Packing'],
  packed: ['Dibungkus', 'Packed'],
  shipped: ['Dalam penghantaran', 'Shipped'],
  delivered: ['Telah diterima', 'Delivered'],
};

let currentOrder;
let linkToken;

function readLink() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get('token');
  if (token !== null) history.replaceState(history.state, '', location.pathname + location.search);
  return token;
}
const alert = el('checkout-alert');
const accessPanel = el('tracking-access');
const claimPanel = el('tracking-claim');
const requestForm = el('tracking-request-form');
const requestButton = requestForm.querySelector('button');
const claimButton = el('tracking-claim-button');
const signOut = el('tracking-sign-out');
const linkUnavailable = 'Pautan semakan melalui e-mel belum tersedia. Hubungi BloomCare untuk bantuan.';
const loadError = 'Tempahan tidak dapat dimuatkan. Sila cuba lagi.';

function notice(message = '') {
  alert.textContent = message;
  alert.hidden = !message;
}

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
  const monthly = Boolean(delivery.shipments?.length);
  const stage = monthly
    ? (delivery.bloomcare_fulfilment_stage === 'awaiting_contact' ? 'awaiting_contact' : 'contacted')
    : delivery.bloomcare_fulfilment_stage ?? (
    !order.delivery ? 'paid' : delivery.order_status === 'delivered' ? 'delivered' :
      delivery.tracking_number || delivery.shipped_at ? 'shipped' :
        delivery.order_status === 'processing' ? 'packing' : 'awaiting_contact'
  );
  const current = Math.max(0, milestones.findIndex(([key]) => key === stage));
  const eventDates = { ...delivery.bloomcare_fulfilment_times, paid: order.paidAt,
    shipped: delivery.shipped_at, delivered: delivery.delivered_at };
  const courier = ['shipped', 'delivered'].includes(stage) ? delivery.tracking_number : null;
  const timeline = el('tracking-steps');
  timeline.replaceChildren();
  const timelineMilestones = monthly ? milestones.slice(0, 3) : milestones;
  for (const [index, [key, label]] of timelineMilestones.entries()) {
    const item = document.createElement('li');
    const heading = document.createElement('h3');
    const date = eventDates[key];
    heading.textContent = label;
    item.append(heading);
    if (index <= current) {
      if (date) {
        const time = document.createElement('time');
        time.dateTime = date;
        time.dataset.date = date;
        item.append(time);
      }
      item.classList.add('reached');
    }
    if (index === current) item.setAttribute('aria-current', 'step');
    if (index === 0) item.append(el('shipping-note').content.cloneNode(true));
    timeline.append(item);
  }
  const annualComplete = monthly && delivery.shipments.every(shipment => shipment.status === 'delivered');
  el('tracking-current').textContent = delivery.order_status === 'cancelled'
    ? 'Tempahan dibatalkan' : annualComplete ? 'Penghantaran selesai' : milestones[current][1];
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
  showMonthlyShipments(order);
  localizeDates();
}

function showMonthlyShipments(order) {
  const shipments = order?.delivery?.shipments ?? [];
  el('monthly-tracking').hidden = !shipments.length;
  if (!shipments.length) return;

  const english = document.documentElement.lang === 'en';
  const delivered = shipments.filter(shipment => shipment.status === 'delivered').length;
  const next = shipments.find(shipment => ['scheduled', 'packing', 'packed'].includes(shipment.status));
  const dateFormat = new Intl.DateTimeFormat(english ? 'en-MY' : 'ms-MY', {
    dateStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur',
  });
  const cancelled = order.delivery.order_status === 'cancelled';
  const summary = english
    ? `${delivered} of ${shipments.length} deliveries complete.`
    : `${delivered} daripada ${shipments.length} penghantaran selesai.`;
  const nextDate = next?.dispatch_date ? dateFormat.format(new Date(next.dispatch_date)) : null;
  const nextSummary = !cancelled && next
    ? (nextDate
        ? (english ? ` Next dispatch: Month ${next.month_number} · ${nextDate}.` : ` Penghantaran seterusnya: Bulan ${next.month_number} · ${nextDate}.`)
        : (english ? ' Dispatch dates will appear once scheduled.' : ' Tarikh penghantaran akan dipaparkan selepas dijadualkan.'))
    : '';
  el('monthly-tracking-summary').textContent = summary + nextSummary;

  const list = el('monthly-shipment-list');
  list.replaceChildren();
  for (const shipment of shipments) {
    const item = document.createElement('li');
    const heading = document.createElement('strong');
    heading.textContent = `${english ? 'Month' : 'Bulan'} ${shipment.month_number}`;
    const status = document.createElement('span');
    status.textContent = (cancelled && shipment.status === 'scheduled')
      ? (english ? 'Cancelled' : 'Dibatalkan')
      : (shipmentStates[shipment.status]?.[english ? 1 : 0] ?? '');
    item.append(heading, status);

    const eventDate = shipment.delivered_at ?? shipment.shipped_at ?? shipment.dispatch_date;
    if (eventDate) {
      const time = document.createElement('time');
      time.dateTime = eventDate;
      time.textContent = dateFormat.format(new Date(eventDate));
      item.append(time);
    }
    if (shipment.tracking_number && ['shipped', 'delivered'].includes(shipment.status)) {
      const tracking = document.createElement('span');
      tracking.className = 'monthly-tracking-reference';
      tracking.textContent = [shipment.courier_name, shipment.tracking_number].filter(Boolean).join(' · ');
      item.append(tracking);
      const url = carrierUrl(shipment.tracking_url);
      if (url) {
        const link = document.createElement('a');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'textlink';
        link.textContent = english ? 'Track parcel' : 'Jejak bungkusan';
        item.append(link);
      }
    }
    list.append(item);
  }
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
    link.append(name, ` · ${order.orderNumber || publicReference(order.id)}`);
    row.append(link);
    list.append(row);
  }
  el('tracking-orders').hidden = orders.length === 0;
}

function showOrder(order, legacy = false) {
  currentOrder = order;
  el('tracking-title').textContent = order.name;
  el('tracking-ref').textContent = order.orderNumber || order.delivery?.order_number || publicReference(order.id);
  showTimeline(order);
  el('tracking-receipt-action').hidden = !legacy;
  if (legacy) el('tracking-receipt').href = path('payment', { order: order.id });
  el('tracking-order').hidden = false;
  if (legacy) setupLogout(signOut);
  else signOut.onclick = async () => {
    signOut.disabled = true;
    try {
      await api('tracking-logout', { body: {} });
      window.location.replace(path('order-status'));
    } catch {
      signOut.disabled = false;
      notice('Log keluar tidak berjaya. Sila cuba lagi.');
    }
  };
  signOut.hidden = false;
  accessPanel.hidden = true;
  claimPanel.hidden = true;
  notice();
}

async function showRequest(message = '') {
  claimPanel.hidden = true;
  accessPanel.hidden = false;
  if (/^(?:BC-)?\d{6}$/i.test(requestedReference)) el('tracking-reference-input').value = requestedReference;
  else if (isOrder(requestedOrder)) el('tracking-reference-input').value = requestedOrder;
  notice(message);
  try {
    const { available } = await api('tracking-config');
    requestButton.disabled = !available;
    if (!available && !message) notice(linkUnavailable);
  } catch {
    if (!message) notice(linkUnavailable);
  }
}

requestForm.addEventListener('submit', async event => {
  event.preventDefault();
  requestButton.disabled = true;
  notice();
  try {
    await api('tracking-request', {
      body: {
        reference: el('tracking-reference-input').value,
        email: el('tracking-email-input').value,
      },
    });
    notice('Jika butiran sepadan, pautan semakan akan dihantar ke e-mel pada resit. Semak juga folder spam.');
  } catch (error) {
    notice(error.status === 400 ? 'Semak nombor tempahan dan alamat e-mel anda.' : linkUnavailable);
  } finally {
    requestButton.disabled = false;
  }
});

claimButton.addEventListener('click', async () => {
  claimButton.disabled = true;
  notice();
  try {
    await api('tracking-claim', { body: { token: linkToken } });
    linkToken = null;
    showOrder(await api('tracking-order'));
    el('tracking-title').focus();
  } catch (error) {
    if (error.status === 410) {
      linkToken = null;
      await showRequest('Pautan semakan tidak sah, telah digunakan atau tamat tempoh. Minta pautan baharu.');
      el('tracking-access-title').focus();
    } else if (!linkToken) {
      await showRequest(loadError);
    } else {
      notice(loadError);
      claimButton.disabled = false;
    }
  }
});

function showClaim(token) {
  linkToken = token;
  el('tracking-order').hidden = true;
  el('tracking-orders').hidden = true;
  signOut.hidden = true;
  accessPanel.hidden = true;
  claimPanel.hidden = false;
  claimButton.disabled = false;
  notice();
}

async function render() {
  try {
    const order = await api('tracking-order');
    if ((!requestedOrder || requestedOrder === order.id)
        && (!requestedReference || requestedReference === order.delivery?.order_number)) {
      showOrder(order);
      return;
    }
  } catch (error) {
    if (error.status !== 401 && error.status !== 404 && error.status !== 503) {
      await showRequest(loadError);
      return;
    }
  }

  // Preserve links from receipts and payment confirmation for active checkout sessions.
  if (isOrder(requestedOrder)) {
    try {
      const order = await api('status', { order: requestedOrder });
      if (order.state === 'paid') {
        showOrder(order, true);
        const { orders } = await api('orders').catch(() => ({ orders: [] }));
        showOtherOrders(orders.filter(other => other.id !== order.id));
        return;
      }
    } catch {
      // The emailed link is the fallback when the checkout session has expired.
    }
  }
  await showRequest();
}

const incomingToken = readLink();
if (location.hostname === 'medieco-bloomcare.vercel.app') {
  const destination = new URL(location.pathname + location.search, 'https://medieco.my');
  if (incomingToken !== null) destination.hash = new URLSearchParams({ token: incomingToken }).toString();
  location.replace(destination);
} else if (incomingToken !== null) {
  showClaim(incomingToken);
} else {
  render();
}
window.addEventListener('hashchange', () => {
  const token = readLink();
  if (token !== null) showClaim(token);
});
document.addEventListener('bloomcare:language', () => {
  localizeDates();
  showMonthlyShipments(currentOrder);
});
window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});
