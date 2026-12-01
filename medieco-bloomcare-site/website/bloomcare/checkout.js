import { money, plans, totals } from './catalog.js';
import { api, el, isOrder, isPlan, path, setupLogout } from './commerce.js';

const stage = el('stage');
const result = el('payment-result');
const params = new URLSearchParams(window.location.search);
const planId = params.get('plan');
const orderId = params.get('order');
const draftKey = (plan) => `bloomcare-cart:${plan}`;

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
      <p class="account-email"><span>E-mel</span> <strong data-no-translate id="member-email"></strong></p>
      <label for="delivery-address">Alamat penghantaran</label>
      <textarea id="delivery-address" name="address" rows="3" autocomplete="street-address" maxlength="480" minlength="10" required aria-describedby="address-hint"></textarea>
      <p id="address-hint">Sertakan poskod, bandar dan negeri. Perubahan hanya untuk tempahan ini.</p>
      <p>Pasukan BloomCare akan menghubungi anda untuk mengesahkan saiz dan kandungan kotak.</p>
      <label class="terms-choice">
        <input name="terms" type="checkbox" required>
        <span><span>Saya bersetuju dengan</span> <a href="../terms/" target="_blank" rel="noopener">Terma dan Syarat</a>.</span>
      </label>
      <div class="actions"><button class="btn primary" type="submit">Sahkan dan Teruskan ke CHIP</button></div>
      <p class="review-note">DuitNow QR, FPX, kad debit dan kad kredit tersedia di halaman CHIP.</p>
    </form>
  `);
  const form = el('delivery-form');
  form.elements.name.value = member.name;
  form.elements.phone.value = member.phone;
  form.elements.address.value = member.address;
  el('member-email').textContent = member.email;

  let id = crypto.randomUUID();
  try {
    const saved = sessionStorage.getItem(draftKey(planId));
    if (isOrder(saved)) id = saved;
    sessionStorage.setItem(draftKey(planId), id);
  } catch {
    // Keep the same id for retries in this page if storage is unavailable.
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    alert('');
    try {
      const order = await api('cart', { body: {
        id, plan: planId, name: form.elements.name.value, phone: form.elements.phone.value,
        address: form.elements.address.value, termsAccepted: form.elements.terms.checked,
      } });
      if (order.state !== 'draft') {
        window.location.assign(path('payment', { order: order.id }));
        return;
      }
      try {
        await openChip(order.id);
      } catch {
        // The order already exists. Its status page can resume the same purchase.
        window.location.assign(path('payment', { order: order.id }));
      }
    } catch (error) {
      if (error.status === 401) requireLogin('cart', { plan: planId });
      else alert(error.status === 400
        ? 'Semak nama, nombor telefon dan alamat penghantaran anda.'
        : 'Butiran tempahan belum dapat disimpan. Sila cuba lagi.');
      submit.disabled = false;
    }
  });
}

async function openChip(id) {
  const payment = await api('pay', { body: { id, language: document.documentElement.lang } });
  if (payment.checkoutUrl) window.location.assign(payment.checkoutUrl);
  else window.location.assign(path('payment', { order: id }));
}

function paymentResult(order, paid) {
  const link = el('result-tracking');
  const retry = el('retry-payment');
  el('result-title').textContent = paid ? 'Bayaran selesai' : 'Bayaran gagal';
  el('result-description').textContent = paid
    ? 'Pasukan BloomCare akan menghubungi anda mengenai saiz dan pilihan kandungan kotak.'
    : 'CHIP belum menerima bayaran. Anda boleh cuba lagi.';
  link.hidden = !paid;
  retry.hidden = paid;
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

async function showPayment(order, returned = false) {
  const status = order.state;
  if (status === 'paid') {
    forgetDraft(order);
    showPanel('Bayaran selesai', `
      <p>Tempahan anda telah disahkan.</p>
      <div class="actions"><a class="btn primary" id="view-tracker">Jejak Tempahan</a></div>
    `);
    el('view-tracker').href = path('order-status', { order: order.id });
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
      <p>Butiran bayaran anda dimasukkan di halaman selamat CHIP.</p>
      <div class="actions"><button class="btn primary" id="open-chip" type="button">Bayar dengan CHIP</button><a class="textlink" id="edit-cart">Kembali ke troli</a></div>
    `);
    el('edit-cart').href = path('cart', { plan: order.plan });
    el('open-chip').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      alert('');
      try {
        await openChip(order.id);
      } catch (error) {
        if (error.status === 401) requireLogin('payment', { order: order.id });
        else if (error.message === 'sold_out') {
          showPanel('Had pakej telah dicapai', '<p>Hubungi BloomCare untuk menyemak ketersediaan pakej.</p>');
        } else {
          alert('Halaman CHIP tidak dapat dibuka. Semak status sebelum mencuba lagi.');
          await refreshPayment();
        }
        button.disabled = false;
      }
    });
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
      <button class="textlink" id="check-payment" type="button">Semak status bayaran</button>
    </div>
  `);
  if (order.checkoutUrl) el('resume-chip').href = order.checkoutUrl;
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
