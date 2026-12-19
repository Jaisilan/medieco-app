import { api, el, isOrder, path, publicReference } from './commerce.js';

const query = new URLSearchParams(window.location.search);
const requestedOrder = query.get('order');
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
const requestButton = requestForm.querySelector('button[type="submit"]');
const codeForm = el('tracking-code-form');
const codeInput = el('tracking-code-input');
const codeButton = codeForm.querySelector('button[type="submit"]');
const emailInput = el('tracking-email-input');
const referenceInput = el('tracking-reference-input');
const receiptPanel = el('tracking-receipt-action');
const receiptToggle = el('tracking-receipt-toggle');
const receiptBody = el('tracking-receipt-body');
const receiptDownload = el('tracking-receipt-download');
receiptToggle.addEventListener('click', () => {
  receiptBody.hidden = !receiptBody.hidden;
  receiptToggle.setAttribute('aria-expanded', String(!receiptBody.hidden));
});
const printedReference = /^(?:BC-)?\d{6}$/i;
const referenceParam = query.get('ref') ?? '';
if (printedReference.test(referenceParam)) referenceInput.value = referenceParam;

function syncRequestLabel() {
  requestButton.textContent = referenceInput.value.trim() ? 'Hantar pautan semakan' : 'Hantar kod';
}

function renderReceipt(receipt, orderId) {
  const time = el('tracking-receipt-date');
  receiptBody.hidden = true;
  receiptToggle.setAttribute('aria-expanded', 'false');
  const valid = Boolean(receipt && Number.isSafeInteger(receipt.amountSen)
    && receipt.amountSen > 0 && !Number.isNaN(Date.parse(receipt.paidAt)));
  receiptPanel.hidden = !valid;
  const downloadable = valid && isOrder(orderId);
  receiptDownload.hidden = !downloadable;
  if (downloadable) {
    receiptDownload.href = path('api/tracking-order', { order: orderId, format: 'pdf' });
    receiptDownload.download = `BloomCare-Receipt-${receipt.reference}.pdf`;
  } else {
    receiptDownload.removeAttribute('href');
    receiptDownload.removeAttribute('download');
  }
  el('tracking-receipt-reference').textContent = valid ? receipt.reference : '';
  time.textContent = '';
  el('tracking-receipt-total').textContent = valid
    ? new Intl.NumberFormat('en-MY', { style: 'currency', currency: 'MYR' }).format(receipt.amountSen / 100) : '';
  if (valid) {
    time.dataset.date = receipt.paidAt;
    time.dateTime = receipt.paidAt;
    localizeDates();
  } else {
    delete time.dataset.date;
    time.removeAttribute('datetime');
  }
}
referenceInput.addEventListener('input', syncRequestLabel);
syncRequestLabel();
const description = el('tracking-access-description');
const emailDescription = 'Gunakan alamat e-mel yang anda gunakan semasa membuat tempahan BloomCare.';
const emptyPanel = el('tracking-empty');
const orderPanel = el('tracking-order');
const claimButton = el('tracking-claim-button');
const signOut = el('tracking-sign-out');
const signInUnavailable = 'Log masuk belum tersedia. Sila cuba lagi kemudian.';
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

function showRenewal(order) {
  const renewal = order.renewal;
  el('tracking-renewal').hidden = !renewal;
  if (!renewal) return;
  const action = el('tracking-renewal-pay');
  action.hidden = !renewal.available;
  if (renewal.available) action.href = path('cart', { plan: 'self-renewal', renewal_for: order.id });
  else action.removeAttribute('href');
  el('tracking-renewal-note').textContent = renewal.paid ? 'Pembaharuan disahkan untuk bulan 7–12.'
    : renewal.available ? 'Bayar RM168 untuk meneruskan penghantaran bagi bulan 7–12.'
      : 'Pembaharuan tidak tersedia. Hubungi khidmat pelanggan BloomCare.';
  el('tracking-renewal-date').hidden = !renewal.available;
  const deadline = el('tracking-renewal-deadline');
  deadline.dateTime = renewal.dueDate;
  deadline.dataset.date = renewal.dueDate + 'T00:00:00+08:00';
  localizeDates();
}

function showOrder(order) {
  currentOrder = order;
  el('tracking-title').textContent = order.name;
  el('tracking-ref').textContent = order.orderNumber || order.delivery?.order_number || publicReference(order.id);
  showTimeline(order);
  renderReceipt(order.receipt, order.id);
  showRenewal(order);
  orderPanel.hidden = false;
  signOut.hidden = false;
  emptyPanel.hidden = true;
  accessPanel.hidden = true;
  claimPanel.hidden = true;
  showOtherOrders((order.orders ?? []).filter(other => other.id !== order.id));
  notice();
}

function showEmpty() {
  currentOrder = undefined;
  orderPanel.hidden = true;
  renderReceipt(null);
  emptyPanel.hidden = false;
  accessPanel.hidden = true;
  claimPanel.hidden = true;
  signOut.hidden = false;
  showOtherOrders([]);
  notice();
}

function changeEmail() {
  description.textContent = emailDescription;
  codeForm.hidden = true;
  requestForm.hidden = false;
  codeInput.value = '';
}

async function showRequest(message = '') {
  currentOrder = undefined;
  emptyPanel.hidden = true;
  orderPanel.hidden = true;
  claimPanel.hidden = true;
  signOut.hidden = true;
  showOtherOrders([]);
  accessPanel.hidden = false;
  changeEmail();
  renderReceipt(null);
  notice(message);
  try {
    const { available } = await api('tracking-config');
    requestButton.disabled = !available;
    if (!available && !message) notice(signInUnavailable);
  } catch {
    if (!message) notice(signInUnavailable);
  }
}

requestForm.addEventListener('submit', async event => {
  event.preventDefault();
  requestButton.disabled = true;
  notice();
  try {
    const reference = referenceInput.value.trim().toUpperCase();
    const body = { email: emailInput.value };
    if (reference) body.reference = reference;
    await api('tracking-request', { body });
    if (reference) {
      notice('Jika butiran sepadan, pautan semakan akan dihantar ke e-mel pada resit. Semak juga folder spam.');
      return;
    }
    description.textContent = 'Masukkan kod 6 digit yang dihantar ke e-mel anda.';
    requestForm.hidden = true;
    codeForm.hidden = false;
    codeInput.focus();
  } catch (error) {
    notice(error.message === 'try_later' ? 'Sila tunggu sebelum meminta kod baharu.'
      : error.message === 'invalid_email' ? 'Semak alamat e-mel anda.'
      : error.message === 'invalid_tracking_details' ? 'Semak nombor tempahan dan alamat e-mel anda.' : signInUnavailable);
  } finally {
    requestButton.disabled = false;
  }
});

el('tracking-change-email').addEventListener('click', () => {
  changeEmail();
  notice();
  emailInput.focus();
});

codeForm.addEventListener('submit', async event => {
  event.preventDefault();
  codeButton.disabled = true;
  notice();
  try {
    await api('tracking-claim', { body: { code: codeInput.value } });
    await render(true);
  } catch (error) {
    notice(error.message === 'invalid_code'
      ? 'Kod tidak sah atau tamat tempoh. Cuba lagi atau minta kod baharu.' : signInUnavailable);
  } finally {
    codeButton.disabled = false;
  }
});

signOut.addEventListener('click', async () => {
  signOut.disabled = true;
  try {
    await api('tracking-logout', { body: {} });
    window.location.replace(path('order-status'));
  } catch {
    signOut.disabled = false;
    notice('Log keluar tidak berjaya. Sila cuba lagi.');
  }
});

claimButton.addEventListener('click', async () => {
  claimButton.disabled = true;
  notice();
  try {
    await api('tracking-claim', { body: { token: linkToken } });
    linkToken = null;
    await render(true);
  } catch (error) {
    if (error.status === 410) {
      linkToken = null;
      await showRequest('Pautan semakan telah tamat tempoh. Log masuk dengan e-mel anda.');
      el('tracking-access-title').focus();
    } else {
      notice(loadError);
      claimButton.disabled = false;
    }
  }
});

function showClaim(token) {
  linkToken = token;
  orderPanel.hidden = true;
  emptyPanel.hidden = true;
  showOtherOrders([]);
  signOut.hidden = true;
  accessPanel.hidden = true;
  claimPanel.hidden = false;
  claimButton.disabled = false;
  notice();
}

async function render(focus = false) {
  try {
    const order = await api('tracking-order', { order: isOrder(requestedOrder) ? requestedOrder : undefined });
    showOrder(order);
    if (focus) el('tracking-title').focus();
  } catch (error) {
    if (error.message === 'no_paid_orders') {
      if (isOrder(requestedOrder)) {
        await showRequest('Tempahan ini tidak tersedia dengan e-mel tersebut.');
        return;
      }
      showEmpty();
      if (focus) emptyPanel.querySelector('h2').focus();
      return;
    }
    await showRequest(error.status === 401 ? '' : loadError);
  }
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
