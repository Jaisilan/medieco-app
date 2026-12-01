import { money, plans, totals } from './catalog.js';
import { api, el, isOrder, isPlan, path, publicReference, setupLogout } from './commerce.js';

const stage = el('stage');
const result = el('payment-result');
const params = new URLSearchParams(window.location.search);
const planId = params.get('plan');
const orderId = params.get('order');
const draftKey = (plan) => `bloomcare-cart:${plan}`;
const paymentMethods = {
  duitnow: ['DuitNow QR', 'Imbas kod QR dengan aplikasi bank atau e-dompet.'],
  fpx: ['FPX', 'Bayar melalui perbankan dalam talian.'],
  card: ['Kad debit atau kredit', 'Masukkan butiran kad pada halaman CHIP.'],
};

function showPanel(heading, content) {
  stage.innerHTML = `<h2 id="stage-heading">${heading}</h2>${content}`;
}

function showSummary(plan, order) {
  const { claim } = totals(plan);
  const amount = order?.amount ?? plan.price;
  el('plan-name').textContent = order?.name ?? plan.name;
  el('plan-description').textContent = `${order?.quantity ?? plan.count} pakej · 12 bulan penjagaan`;
  el('plan-price').textContent = money(amount);
  el('plan-claim').textContent = money(claim);
  el('plan-net').textContent = money(amount - claim);
  el('order-summary').hidden = false;
}

function alert(message) {
  const notice = el('checkout-alert');
  notice.textContent = message;
  notice.hidden = !message;
}

function requireLogin(destination, query) {
  const params = destination === 'cart' ? query : { view: destination, ...query };
  window.location.replace(path('', params));
}

function showError(error) {
  const message = error.status === 503
    ? 'Tempahan dalam talian belum tersedia. Sila cuba lagi kemudian.'
    : 'Tempahan tidak dapat dimuatkan. Sila cuba lagi.';
  showPanel('Tempahan BloomCare', '<p id="checkout-problem"></p><div class="actions"><a class="btn primary" href="../#pelan">Lihat semua pelan</a></div>');
  el('checkout-problem').textContent = message;
}

async function loadPaymentMethods(plan) {
  const status = el('payment-method-status');
  const choices = el('payment-method-options');
  const retry = el('reload-payment-methods');
  const submit = el('checkout-submit');
  retry.hidden = true;
  submit.disabled = true;
  choices.replaceChildren();
  status.textContent = 'Menyemak kaedah pembayaran CHIP…';

  try {
    const { methods } = await api('methods', { plan });
    const available = new Set(methods);
    for (const [id, [title, hint]] of Object.entries(paymentMethods)) {
      const enabled = available.has(id);
      const label = document.createElement('label');
      label.className = 'payment-method';
      const input = document.createElement('input');
      Object.assign(input, { type: 'radio', name: 'method', value: id, required: enabled, disabled: !enabled });
      const description = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = title;
      const guide = document.createElement('small');
      guide.textContent = enabled ? hint : 'Kaedah ini belum tersedia daripada CHIP.';
      description.append(name, guide);
      label.append(input, description);
      choices.append(label);
    }

    const anyAvailable = Object.keys(paymentMethods).some(id => available.has(id));
    submit.disabled = !anyAvailable;
    retry.hidden = anyAvailable;
    status.textContent = anyAvailable ? '' : 'Tiada kaedah bayaran tersedia buat masa ini.';
  } catch (error) {
    if (error.status === 401) requireLogin('cart', { plan });
    else {
      status.textContent = 'Kaedah pembayaran CHIP belum dapat disemak. Sila cuba lagi.';
      retry.hidden = false;
    }
  }
}

async function cart() {
  if (!isPlan(planId)) {
    window.location.replace(path() + '#pelan');
    return;
  }
  const member = await api('session');
  setupLogout(el('sign-out'));
  el('review-badge').hidden = !member.review;
  showSummary(plans[planId]);
  showPanel('Butiran penghantaran', `
    <p class="message verified">${member.review ? 'Akaun EWN contoh' : 'Keahlian EWN disahkan'}</p>
    <form id="delivery-form">
      <label for="recipient-name">Nama penerima</label>
      <input id="recipient-name" name="name" autocomplete="name" maxlength="120" required>
      <label for="recipient-phone">Nombor telefon</label>
      <input id="recipient-phone" name="phone" type="tel" autocomplete="tel" maxlength="32" minlength="7" required>
      ${member.review ? '' : '<p class="account-email"><span>E-mel</span> <strong data-no-translate id="member-email"></strong></p>'}
      <label for="delivery-address">Alamat penghantaran</label>
      <textarea id="delivery-address" name="address" rows="3" autocomplete="street-address" maxlength="480" minlength="10" required aria-describedby="address-hint"></textarea>
      <p id="address-hint">Sertakan poskod, bandar dan negeri. Perubahan hanya untuk tempahan ini.</p>
      ${member.review ? `
        <label class="receipt-email-label" for="receipt-email">E-mel untuk resit ujian (pilihan)</label>
        <input id="receipt-email" name="receiptEmail" type="email" autocomplete="email" maxlength="254" aria-describedby="receipt-email-hint">
        <p id="receipt-email-hint">Masukkan e-mel anda sendiri untuk meminta resit daripada CHIP.</p>
      ` : '<p>Pasukan BloomCare akan menghubungi anda untuk mengesahkan saiz dan kandungan kotak.</p>'}
      <fieldset class="payment-methods">
        <legend>Kaedah bayaran</legend>
        <div id="payment-method-options"></div>
        <p id="payment-method-status" role="status"></p>
        <button class="textlink" type="button" id="reload-payment-methods" hidden>Cuba Lagi</button>
      </fieldset>
      <label class="terms-choice">
        <input name="terms" type="checkbox" required>
        <span><span>Saya bersetuju dengan</span> <a href="../terms/" target="_blank" rel="noopener">Terma dan Syarat</a>.</span>
      </label>
      <div class="actions"><button class="btn primary" id="checkout-submit" type="submit" disabled>Sahkan dan Teruskan ke CHIP</button></div>
      <p class="review-note">Butiran bayaran anda dimasukkan di halaman selamat CHIP.</p>
    </form>
  `);
  const form = el('delivery-form');
  form.elements.name.value = member.name;
  form.elements.phone.value = member.phone;
  form.elements.address.value = member.address;
  if (!member.review) el('member-email').textContent = member.email;
  el('reload-payment-methods').addEventListener('click', () => loadPaymentMethods(planId));
  loadPaymentMethods(planId);

  let id = crypto.randomUUID();
  try {
    const saved = sessionStorage.getItem(draftKey(planId));
    if (isOrder(saved)) id = saved;
  } catch {
    // Keep the same id for retries in this page if storage is unavailable.
  }
  rememberDraft(id);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = el('checkout-submit');
    const method = new FormData(form).get('method');
    if (!Object.hasOwn(paymentMethods, method)) return;
    submit.disabled = true;
    alert('');
    try {
      const details = {
        plan: planId, name: form.elements.name.value, phone: form.elements.phone.value,
        address: form.elements.address.value, termsAccepted: form.elements.terms.checked,
        ...(member.review && { receiptEmail: form.elements.receiptEmail.value }),
      };
      let order = await api('cart', { body: { id, ...details } });
      try {
        let payment = await requestPayment(order.id, method);
        if (payment.state === 'closed') {
          id = crypto.randomUUID();
          rememberDraft(id);
          order = await api('cart', { body: { id, ...details } });
          payment = await requestPayment(order.id, method);
        }
        window.location.assign(payment.checkoutUrl ?? path('payment', { order: order.id }));
      } catch (error) {
        if (error.message === 'method_unavailable') {
          await loadPaymentMethods(planId);
          alert('Kaedah bayaran yang dipilih tidak lagi tersedia. Pilih kaedah lain.');
        } else if (error.message === 'sold_out') {
          alert('Had pakej telah dicapai');
          submit.disabled = false;
        } else if (error.status === 429) {
          alert(error.message === 'receipt_limit_reached'
            ? 'Had resit ujian untuk e-mel ini telah dicapai. Kosongkan alamat e-mel atau cuba lagi kemudian.'
            : 'Had percubaan bayaran ujian telah dicapai. Sila cuba lagi kemudian.');
          submit.disabled = false;
        } else {
          // Keep the same order if the CHIP purchase may already exist.
          window.location.assign(path('payment', { order: order.id }));
        }
      }
    } catch (error) {
      if (error.status === 401) requireLogin('cart', { plan: planId });
      else if (error.message === 'invalid_receipt_email') alert('Masukkan alamat e-mel yang sah untuk resit ujian.');
      else alert(error.status === 400
        ? 'Semak nama, nombor telefon dan alamat penghantaran anda.'
        : 'Butiran tempahan belum dapat disimpan. Sila cuba lagi.');
      submit.disabled = false;
    }
  });
}

function rememberDraft(id) {
  try {
    sessionStorage.setItem(draftKey(planId), id);
  } catch {
    // The order remains available in this page even without browser storage.
  }
}

function requestPayment(id, method) {
  return api('pay', { body: { id, method, language: document.documentElement.lang } });
}

function paymentResult(order, paid) {
  const link = el('result-tracking');
  const retry = el('retry-payment');
  el('result-title').textContent = paid ? 'Bayaran selesai' : 'Bayaran gagal';
  el('result-description').textContent = paid
    ? order.testMode ? 'Bayaran ujian disahkan oleh CHIP. Resit anda tersedia.' : 'Bayaran disahkan oleh CHIP. Resit anda tersedia.'
    : 'CHIP belum menerima bayaran. Anda boleh cuba lagi.';
  link.hidden = !paid;
  retry.hidden = paid;
  el('result-receipt').hidden = !paid;
  if (paid) link.href = path('order-status', { order: order.id });
  if (!result.open) result.showModal();
}

function forgetDraft(order) {
  try {
    if (sessionStorage.getItem(draftKey(order.plan)) === order.id) sessionStorage.removeItem(draftKey(order.plan));
  } catch {
    // Only the server order is authoritative.
  }
}

function showReceipt(order) {
  showPanel(order.testMode ? 'Resit bayaran ujian' : 'Resit bayaran', `
    <div class="receipt-detail">
      <p id="receipt-plan" class="plan-name"></p>
      <dl>
        <div><dt>Nombor tempahan</dt><dd id="receipt-order" data-no-translate></dd></div>
        <div id="receipt-date-row"><dt>Tarikh bayaran</dt><dd><time id="receipt-date" data-no-translate></time></dd></div>
        <div class="due"><dt>Jumlah bayaran</dt><dd id="receipt-amount"></dd></div>
      </dl>
      <p id="receipt-email-note" hidden><span>Resit diminta daripada CHIP untuk</span> <strong id="receipt-recipient" data-no-translate></strong></p>
    </div>
    <div class="actions">
      <a class="btn primary" id="view-tracker">Jejak Tempahan</a>
      <button type="button" id="print-receipt" class="textlink">Cetak resit</button>
    </div>
  `);
  el('receipt-plan').textContent = order.name;
  el('receipt-order').textContent = publicReference(order.id);
  el('receipt-amount').textContent = money(order.amount);
  el('receipt-email-note').hidden = !order.receiptEmail;
  if (order.receiptEmail) el('receipt-recipient').textContent = order.receiptEmail;
  const time = el('receipt-date');
  el('receipt-date-row').hidden = !order.paidAt;
  if (order.paidAt) {
    time.dateTime = order.paidAt;
    const format = () => {
      time.textContent = new Intl.DateTimeFormat(document.documentElement.lang + '-MY', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
      }).format(new Date(order.paidAt));
    };
    format();
    document.addEventListener('bloomcare:language', format);
  }
  el('view-tracker').href = path('order-status', { order: order.id });
  el('print-receipt').addEventListener('click', () => window.print());
}

async function showPayment(order, returned = false) {
  const status = order.state;
  if (status === 'paid') {
    forgetDraft(order);
    showReceipt(order);
    if (returned) paymentResult(order, true);
    return;
  }

  if (status === 'closed') {
    forgetDraft(order);
    showPanel('Bayaran tamat atau dibatalkan', `
      <p>Buka troli untuk memulakan bayaran baharu.</p>
      <div class="actions"><a class="btn primary" id="new-cart">Kembali ke troli</a></div>
    `);
    el('new-cart').href = path('cart', { plan: order.plan });
    if (returned) paymentResult(order, false);
    return;
  }

  if (status === 'draft') {
    showPanel('Sambung ke pembayaran', `
      <p>Pilih kaedah bayaran di troli sebelum meneruskan ke CHIP.</p>
      <div class="actions"><a class="btn primary" id="edit-cart">Kembali ke troli</a></div>
    `);
    el('edit-cart').href = path('cart', { plan: order.plan });
    return;
  }

  const messages = {
    creating: ['Bayaran sedang disediakan', 'Semak status sebelum memulakan bayaran lain.'],
    pending: ['Bayaran sedang diproses', 'Tunggu pengesahan daripada CHIP dan semak status.'],
    failed: ['Bayaran gagal', 'Anda boleh mencuba lagi di halaman CHIP untuk tempahan yang sama.'],
    open: ['Bayaran belum selesai', 'Sambung bayaran di halaman CHIP.'],
  };
  const [title, description] = messages[status] ?? messages.pending;
  showPanel(title, `
    <p>${description}</p>
    <div class="actions">
      ${order.checkoutUrl ? '<a class="btn primary" id="resume-chip">Sambung Bayaran CHIP</a>' : ''}
      ${order.canChangeMethod ? '<button class="textlink" id="change-payment" type="button">Tukar kaedah bayaran</button>' : ''}
      <button class="textlink" id="check-payment" type="button">Semak status bayaran</button>
    </div>
  `);
  if (order.checkoutUrl) el('resume-chip').href = order.checkoutUrl;
  el('change-payment')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    alert('');
    try {
      const next = await api('change-method', { body: { id: order.id } });
      if (next.state === 'closed') {
        forgetDraft(order);
        window.location.assign(path('cart', { plan: order.plan }));
      } else {
        await refreshPayment();
      }
    } catch {
      alert('Kaedah bayaran belum dapat ditukar. Semak status bayaran dan cuba lagi.');
      button.disabled = false;
    }
  });
  el('check-payment').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    await refreshPayment();
    button.disabled = false;
  });
  if (returned && status === 'failed') paymentResult(order, false);
}

async function refreshPayment(returned = false) {
  try {
    const order = await api('status', { order: orderId });
    if (!isPlan(order.plan)) throw new Error('Unknown plan');
    if (el('sign-out').hidden) setupLogout(el('sign-out'));
    el('review-badge').hidden = !order.review;
    showSummary(plans[order.plan], order);
    await showPayment(order, returned);
  } catch (error) {
    if (error.status === 401) requireLogin('payment', { order: orderId });
    else showError(error);
  }
}

async function initialize() {
  if (document.body.dataset.stage === 'cart') {
    try {
      await cart();
    } catch (error) {
      if (error.status === 401) requireLogin('cart', { plan: planId });
      else showError(error);
    }
  } else if (!isOrder(orderId)) {
    window.location.replace(isPlan(planId) ? path('cart', { plan: planId }) : path() + '#pelan');
  } else {
    const returned = params.get('chip') === 'return';
    if (returned) window.history.replaceState(null, '', path('payment', { order: orderId }));
    await refreshPayment(returned);
  }
}

initialize();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});
