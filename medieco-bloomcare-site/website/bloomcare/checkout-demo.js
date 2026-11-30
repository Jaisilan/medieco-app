import { money, plans, totals } from './catalog.js';
import { checkoutPath, clearSession, demoMember, readSession, saveSession } from './checkout-session.js';
import { newOrderId, orderPath, readOrder, recordPayment } from './order-demo.js';
import { chipPaymentMethods, chipPaymentStatus, hasChipSandboxAccess, readChipAttempt, startChipCheckout } from './chip-sandbox.js';

const page = document.body.dataset.stage;
const stage = document.querySelector('#stage');
const orderSummary = document.querySelector('#order-summary');
const signOut = document.querySelector('#sign-out');
const title = document.querySelector('h1');
const params = new URLSearchParams(window.location.search);
const requestedPlan = params.get('plan');
const result = document.querySelector('#payment-result');
const paymentMethods = {
  duitnow: ['DuitNow QR', 'Imbas kod QR dengan aplikasi bank atau e-dompet.'],
  fpx: ['FPX', 'Bayar melalui perbankan dalam talian.'],
  card: ['Kad debit atau kredit', 'Masukkan butiran kad pada halaman CHIP.'],
};

function paymentOptions(available) {
  const first = Object.keys(paymentMethods).find((id) => available.includes(id));
  return Object.entries(paymentMethods).map(([id, [label, hint]]) => {
    const enabled = available.includes(id);
    return `<label class="payment-method">
      <input type="radio" name="payment-method" value="${id}" ${enabled ? '' : 'disabled'} ${id === first ? 'checked' : ''}>
      <span><strong>${label}</strong><small>${enabled ? hint : 'Tidak tersedia dalam mod ujian.'}</small></span>
    </label>`;
  }).join('');
}

function selectedMethod() {
  return stage.querySelector('[name="payment-method"]:checked')?.value;
}

function showPanel(heading, content) {
  stage.innerHTML = `<h2 id="stage-heading">${heading}</h2>${content}`;
}

function showSummary(plan) {
  const { claim, net } = totals(plan);
  const details = {
    'plan-name': plan.name,
    'plan-description': `${plan.count} pakej · 12 bulan penjagaan`,
    'plan-price': money(plan.price),
    'plan-claim': money(claim),
    'plan-net': money(net),
  };
  for (const [id, value] of Object.entries(details)) {
    document.getElementById(id).textContent = value;
  }
  orderSummary.hidden = false;
}

function showStorageError(plan) {
  showPanel('Pratonton tidak dapat diteruskan', `
    <p>Benarkan storan pelayar untuk mencuba tempahan.</p>
    <div class="actions"><a class="btn primary" href="${checkoutPath('', plan)}">Kembali ke pelan</a></div>
  `);
}

function showCart(session) {
  showPanel('Butiran penghantaran', `
    <p class="message verified">Keahlian EWN disahkan · Akaun contoh</p>
    <dl class="member-details">
      <div><dt>Nama penerima</dt><dd>${demoMember.name}</dd></div>
      <div><dt>Nombor telefon</dt><dd>${demoMember.phone}</dd></div>
      <div><dt>E-mel</dt><dd>${demoMember.email}</dd></div>
    </dl>
    <form id="delivery-form" autocomplete="off">
      <label for="delivery-address">Alamat penghantaran</label>
      <textarea id="delivery-address" name="deliveryAddress" rows="3" required aria-describedby="address-hint"></textarea>
      <p id="address-hint">Anda boleh mengubah alamat untuk tempahan ini.</p>
      <div class="actions"><button class="btn primary" type="submit">Sahkan dan Teruskan ke CHIP</button></div>
    </form>
  `);
  const form = stage.querySelector('#delivery-form');
  const address = form.elements.deliveryAddress;
  address.value = session.deliveryAddress ?? demoMember.address;
  address.addEventListener('input', () => address.setCustomValidity(''));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const deliveryAddress = address.value.trim();
    if (!deliveryAddress) {
      address.setCustomValidity(document.documentElement.lang === 'en' ? 'Enter a delivery address.' : 'Masukkan alamat penghantaran.');
      address.reportValidity();
      return;
    }
    try {
      saveSession(session.plan, 'payment', { orderId: session.orderId ?? newOrderId(), deliveryAddress });
    } catch {
      showStorageError(session.plan);
      return;
    }
    window.location.assign(checkoutPath('payment', session.plan));
  });
}

function showResult(order) {
  const trackingLink = result.querySelector('#result-tracking');
  const retry = result.querySelector('#retry-payment');
  result.querySelector('h2').textContent = order ? 'Bayaran selesai' : 'Bayaran gagal';
  const description = result.querySelector('p');
  description.textContent = order
    ? 'Nombor tempahan contoh anda ialah '
    : 'Bayaran contoh tidak berjaya. Cuba lagi untuk melengkapkan tempahan anda.';
  if (order) description.append(order.id + '.');
  trackingLink.hidden = !order;
  retry.hidden = Boolean(order);
  if (order) trackingLink.href = orderPath(order.id);
  result.showModal();
  (order ? trackingLink : retry).focus();
}

function showPayment(session) {
  showPanel('Pilih cara pembayaran', `
    <fieldset class="payment-methods"><legend>Kaedah bayaran</legend>${paymentOptions(Object.keys(paymentMethods))}</fieldset>
    <div class="actions">
      <button class="btn primary" id="simulate-payment" type="button">Simulasi Bayaran</button>
      <button class="textlink" id="simulate-failure" type="button">Uji bayaran gagal</button>
    </div>
  `);
  stage.querySelector('#simulate-payment').addEventListener('click', () => {
    let order;
    try {
      order = recordPayment(session.orderId, session.plan, selectedMethod());
    } catch {
      showStorageError(session.plan);
      return;
    }
    showReceipt(order);
    showResult(order);
  });
  stage.querySelector('#simulate-failure').addEventListener('click', () => showResult(null));
}

function showChipPayment(session, attempt) {
  const method = Object.hasOwn(paymentMethods, attempt?.method) ? paymentMethods[attempt.method][0] : '';
  showPanel('Bayar dengan CHIP · Mod ujian', `
    <p>${attempt ? 'Semak status atau sambung bayaran ujian di CHIP.' : 'Anda akan dibawa ke halaman bayaran ujian CHIP.'}</p>
    ${attempt ? (method ? `<p><strong>${method}</strong></p>` : '') : `
      <fieldset class="payment-methods" id="chip-methods" hidden><legend>Kaedah bayaran</legend><div></div></fieldset>`}
    <div class="actions">
      <button class="btn primary" id="start-chip" type="button" ${attempt ? '' : 'disabled'}>${attempt ? 'Sambung Bayaran CHIP' : 'Teruskan ke CHIP'}</button>
      ${attempt ? '<button class="textlink" id="check-chip" type="button">Semak status bayaran</button>' : '<button class="textlink" id="retry-methods" type="button" hidden>Cuba Lagi</button>'}
    </div>
    <p class="message" id="chip-status-message" role="status" hidden></p>
  `);

  const start = stage.querySelector('#start-chip');
  const check = stage.querySelector('#check-chip');
  const status = stage.querySelector('#chip-status-message');
  const methods = stage.querySelector('#chip-methods');
  const retryMethods = stage.querySelector('#retry-methods');

  function showStatus(message) {
    status.textContent = message;
    status.hidden = false;
  }

  start.addEventListener('click', async () => {
    const choice = selectedMethod();
    start.disabled = true;
    if (methods) methods.disabled = true;
    try {
      await startChipCheckout(session, choice);
    } catch {
      showStatus('Halaman CHIP tidak dapat dibuka. Sila cuba lagi.');
      start.disabled = false;
      if (methods) methods.disabled = false;
    }
  });

  async function loadMethods() {
    retryMethods.hidden = true;
    showStatus('Menyemak kaedah pembayaran CHIP…');
    try {
      const available = await chipPaymentMethods(session);
      methods.querySelector('div').innerHTML = paymentOptions(available);
      methods.hidden = false;
      start.disabled = false;
      if (Object.keys(paymentMethods).some((id) => available.includes(id))) status.hidden = true;
      else showStatus('CHIP menyediakan pembayaran ujian umum untuk akaun ini.');
    } catch {
      showStatus('Kaedah pembayaran CHIP belum dapat disemak. Sila cuba lagi.');
      retryMethods.hidden = false;
    }
  }

  async function checkStatus() {
    check.disabled = true;
    try {
      const paymentStatus = await chipPaymentStatus(session, attempt);
      if (paymentStatus === 'paid') {
        const order = recordPayment(session.orderId, session.plan, attempt.method);
        showReceipt(order);
        showResult(order);
      } else if (paymentStatus === 'error') {
        showResult(null);
      } else if (paymentStatus === 'cancelled' || paymentStatus === 'expired') {
        start.disabled = true;
        showStatus('Bayaran ujian dibatalkan atau tamat tempoh.');
      } else if (paymentStatus === 'pending_execute') {
        start.disabled = true;
        showStatus('CHIP masih memproses bayaran ujian.');
      } else {
        showStatus('Bayaran ujian belum selesai.');
      }
    } catch {
      showStatus('Status CHIP belum dapat disemak. Sila cuba lagi.');
    } finally {
      check.disabled = false;
    }
  }

  if (check) {
    check.addEventListener('click', checkStatus);
    if (params.get('chip') === 'return') checkStatus();
  }
  if (methods) {
    retryMethods.addEventListener('click', loadMethods);
    loadMethods();
  }
}

function showReceipt(order) {
  title.textContent = 'Bayaran selesai';
  document.querySelector('.heading p').textContent = 'Jejak tempahan anda untuk perkembangan penghantaran.';
  const method = Object.hasOwn(paymentMethods, order.method) ? paymentMethods[order.method][0] : '';
  showPanel('Tempahan disahkan', `
    <p>Nombor tempahan contoh <strong>${order.id}</strong></p>
    ${method ? `<p><span>Kaedah bayaran</span> · <strong>${method}</strong></p>` : ''}
    <div class="actions"><a class="btn primary" href="${orderPath(order.id)}">Jejak Tempahan</a></div>
  `);
}

function render() {
  const session = readSession();
  signOut.hidden = !session;
  orderSummary.hidden = true;
  stage.replaceChildren();

  if (!session?.plan || (requestedPlan !== null && requestedPlan !== session.plan)) {
    window.location.replace(checkoutPath('', requestedPlan ?? session?.plan));
    return;
  }

  const { plan, step, orderId } = session;
  const order = readOrder(orderId);
  if (page === 'cart' && order) {
    window.location.replace(orderPath(order.id));
    return;
  }
  if (page === 'payment' && step === 'cart') {
    window.location.replace(checkoutPath('cart', plan));
    return;
  }

  showSummary(plans[plan]);
  if (page === 'cart') showCart(session);
  else if (order) showReceipt(order);
  else if (hasChipSandboxAccess()) showChipPayment(session, readChipAttempt(orderId));
  else showPayment(session);
}

signOut.addEventListener('click', () => {
  const session = readSession();
  clearSession();
  window.location.replace(checkoutPath('', session?.plan));
});

if (result) {
  result.addEventListener('close', () => {
    const next = stage.querySelector('#simulate-payment, #start-chip, a');
    next?.focus();
  });
}

render();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) render();
});
