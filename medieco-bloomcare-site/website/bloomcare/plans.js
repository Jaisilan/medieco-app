import { observeFloatingNav } from './floating-nav.js';
import { plans } from './catalog.js';
import { api, isOrder, path } from './commerce.js';

const el = (id) => document.getElementById(id);
const planLinks = document.querySelectorAll('[data-choose]');
const memberDialog = el('member-dialog');
const dialogError = el('member-error');
const menu = el('menu');
const menuButton = document.querySelector('.hamb');
const params = new URLSearchParams(window.location.search);
const resumePayment = params.get('view') === 'payment';
const cartSelection = Object.fromEntries(
  ['box_option', 'brand', 'brand2', 'ref', 'renewal_for']
    .filter(key => params.has(key)).map(key => [key, params.get(key)]),
);
let selectedPlan;
let trackingId;
let restoreMenuFocus = false;
let checkoutAvailable;
const unavailableMessage = 'Tempahan dalam talian belum dibuka. Sila semak semula nanti.';

function destination() {
  if (selectedPlan) return path('cart', { plan: selectedPlan, ...cartSelection });
  if (resumePayment && isOrder(trackingId)) return path('payment', { order: trackingId });
  return path('order-status', isOrder(trackingId) ? { order: trackingId } : {});
}

const emailForm = el('member-email-form');
const codeForm = el('member-code-form');
const emailInput = el('member-email');
const codeInput = el('member-code');
const emailButton = emailForm.querySelector('button');
const codeButton = codeForm.querySelector('button');
let codeSent = false;
let requestVersion = 0;
const verificationErrors = {
  invalid_email: 'Semak alamat e-mel berdaftar Warisan anda.',
  invalid_code: 'Kod tidak sah atau tamat tempoh. Cuba lagi atau minta kod baharu.',
  not_registered: 'E-mel ini belum berdaftar dengan Warisan. Daftar dan sahkan semula untuk meneruskan.',
  member_ineligible: 'Keahlian Warisan anda tidak layak untuk tempahan BloomCare. Hubungi Warisan untuk bantuan.',
  try_later: 'Sila tunggu sebelum meminta kod baharu.',
};

function updateMemberDialog() {
  const available = checkoutAvailable === true;
  emailForm.hidden = !available || codeSent;
  codeForm.hidden = !available || !codeSent;
  el('member-resend').hidden = !emailInput.value;
  emailButton.disabled = !available;
  codeButton.disabled = !available;
  el('warisan-registration').hidden = !available || !selectedPlan || codeSent;
  el('member-title').textContent = checkoutAvailable === false ? 'Tempahan BloomCare' : 'Sahkan keahlian EWN';
  el('member-description').textContent = checkoutAvailable === false ? unavailableMessage
    : checkoutAvailable !== true ? 'Menyemak ketersediaan tempahan…'
      : codeSent ? 'Masukkan kod 6 digit yang dihantar ke e-mel anda.'
        : 'Masukkan e-mel yang anda gunakan untuk mendaftar dengan Warisan.';
}

function showVerificationError(error) {
  dialogError.textContent = verificationErrors[error.message] ??
    'Pengesahan Warisan belum tersedia. Sila cuba lagi kemudian.';
  dialogError.hidden = false;
}

async function sendCode() {
  const version = requestVersion;
  emailButton.disabled = true;
  el('member-resend').disabled = true;
  dialogError.hidden = true;
  try {
    await api('member-code', {
      plan: selectedPlan,
      query: cartSelection,
      order: resumePayment && isOrder(trackingId) ? trackingId : undefined,
      body: { email: emailInput.value },
    });
    if (version !== requestVersion) return;
    codeSent = true;
    codeInput.value = '';
    updateMemberDialog();
    codeInput.focus();
  } catch (error) {
    if (version === requestVersion) showVerificationError(error);
  } finally {
    if (version === requestVersion) {
      emailButton.disabled = false;
      el('member-resend').disabled = false;
    }
  }
}

emailForm.addEventListener('submit', event => {
  event.preventDefault();
  sendCode();
});
el('member-resend').addEventListener('click', sendCode);
el('member-change-email').addEventListener('click', () => {
  requestVersion++;
  codeSent = false;
  dialogError.hidden = true;
  updateMemberDialog();
  emailInput.focus();
});
codeForm.addEventListener('submit', async event => {
  event.preventDefault();
  const version = requestVersion;
  codeButton.disabled = true;
  dialogError.hidden = true;
  try {
    await api('member-verify', { body: { code: codeInput.value } });
    if (version === requestVersion) window.location.assign(destination());
  } catch (error) {
    if (version !== requestVersion) return;
    if (['not_registered', 'member_ineligible'].includes(error.message)) {
      codeSent = false;
      updateMemberDialog();
    }
    showVerificationError(error);
  } finally {
    if (version === requestVersion) codeButton.disabled = false;
  }
});

function requestMember(plan, orderId, emailedCode = '') {
  requestVersion++;
  codeSent = Boolean(emailedCode);
  codeInput.value = emailedCode;
  if (emailedCode) emailInput.value = '';
  el('member-resend').disabled = false;
  selectedPlan = plan;
  trackingId = orderId;
  for (const link of planLinks) {
    link.closest('.plan').classList.toggle('selected', link.dataset.choose === (plan ?? 'personal'));
  }
  el('member-plan').textContent = plan ? plans[plan].name : '';
  el('member-plan').hidden = !plan;
  updateMemberDialog();
  dialogError.hidden = true;

  if (!memberDialog.open) memberDialog.showModal();
  focusMemberStep();

  continueSession();
}

function focusMemberStep() {
  if (checkoutAvailable === true) (codeSent ? codeButton : emailInput).focus();
}

function continueSession() {
  if (checkoutAvailable !== true) return;
  const version = requestVersion;
  api('session').then(() => {
    if (memberDialog.open && version === requestVersion) window.location.assign(destination());
  }).catch(() => {
    // A customer without a verified session can request a code in the dialog.
  });
}

for (const link of planLinks) {
  link.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    restoreMenuFocus = menu.contains(link);
    requestMember(link.dataset.choose);
  });
}

memberDialog.addEventListener('close', () => {
  requestVersion++;
  if (restoreMenuFocus) menuButton.focus({ preventScroll: true });
  restoreMenuFocus = false;
});

if (!el('brand-dialog')) {
  observeFloatingNav(document.querySelector('.nav'), document.querySelector('.topbar'));
  document.querySelector('a[href="#soalan-tajaan"]')?.addEventListener('click', () => {
    el('soalan-tajaan').open = true;
  });
  menuButton.setAttribute('aria-controls', 'menu');
  menuButton.addEventListener('click', () => {
    menuButton.setAttribute('aria-expanded', String(menu.classList.toggle('open')));
  });
  menu.addEventListener('click', (event) => {
    if (!event.target.closest('a')) return;
    menu.classList.remove('open');
    menuButton.setAttribute('aria-expanded', 'false');
  });
}

function takeEmailedCode() {
  const code = new URLSearchParams(location.hash.slice(1)).get('verification-code');
  if (code === null) return '';
  history.replaceState(history.state, '', location.pathname + location.search);
  return /^[0-9]{6}$/.test(code) ? code : '';
}

function openRequestedMember(emailedCode) {
  const requestedPlan = params.get('plan');
  if (resumePayment) requestMember(undefined, params.get('order'), emailedCode);
  else if (Object.hasOwn(plans, requestedPlan)) requestMember(requestedPlan, undefined, emailedCode);
}

const emailedCode = takeEmailedCode();
if (params.get('view') === 'orders') {
  const order = params.get('order');
  window.location.replace(path('order-status', isOrder(order) ? { order } : {}));
} else {
  openRequestedMember(emailedCode);
}
window.addEventListener('hashchange', () => {
  const code = takeEmailedCode();
  if (code) openRequestedMember(code);
});

if (params.has('signin')) {
  const notice = el('sign-in-notice');
  const status = params.get('signin');
  const messages = {
    ineligible: 'Keahlian EWN anda belum layak untuk membuat tempahan BloomCare.',
    unavailable: unavailableMessage,
  };
  notice.textContent = Object.hasOwn(messages, status)
    ? messages[status] : 'Log masuk EWN tidak berjaya. Sila cuba lagi.';
  notice.hidden = false;
}

async function checkCheckoutAvailability() {
  try {
    checkoutAvailable = (await api('checkout-mode')).available === true;
  } catch {
    checkoutAvailable = false;
  }
  if (memberDialog.open) {
    updateMemberDialog();
    focusMemberStep();
    continueSession();
  }
}

checkCheckoutAvailability();
