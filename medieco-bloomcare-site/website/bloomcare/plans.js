import { observeFloatingNav } from './floating-nav.js';
import { plans } from './catalog.js';
import { api, isOrder, loginPath, path } from './commerce.js';

const el = (id) => document.getElementById(id);
const planLinks = document.querySelectorAll('[data-choose]');
const memberDialog = el('member-dialog');
const dialogError = el('member-error');
const menu = el('menu');
const menuButton = document.querySelector('.hamb');
const params = new URLSearchParams(window.location.search);
const resumePayment = params.get('view') === 'payment';
let selectedPlan;
let trackingId;
let restoreMenuFocus = false;
let checkoutAvailable;
const unavailableMessage = 'Tempahan dalam talian belum dibuka. Sila semak semula nanti.';

function destination() {
  if (selectedPlan) return path('cart', { plan: selectedPlan });
  if (resumePayment && isOrder(trackingId)) return path('payment', { order: trackingId });
  return path('order-status', isOrder(trackingId) ? { order: trackingId } : {});
}

async function continueWithMember() {
  const button = el('ewn-sign-in');
  button.disabled = true;
  dialogError.hidden = true;
  try {
    await api('session');
    window.location.assign(destination());
  } catch (error) {
    if (error.status === 401 && error.message === 'sign_in_required') {
      const order = isOrder(trackingId) ? { order: trackingId } : {};
      window.location.assign(selectedPlan
        ? loginPath('cart', { plan: selectedPlan })
        : loginPath(resumePayment ? 'payment' : 'order-status', order));
    } else {
      dialogError.textContent = 'Tempahan dalam talian belum tersedia. Sila cuba lagi kemudian.';
      dialogError.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
}

function updateMemberDialog(plan) {
  const signIn = el('ewn-sign-in');
  el('warisan-registration').hidden = !plan || checkoutAvailable !== true;
  signIn.hidden = checkoutAvailable !== true;
  signIn.disabled = checkoutAvailable !== true;
  el('member-title').textContent = checkoutAvailable === false ? 'Tempahan BloomCare' : 'Log masuk dengan EWN';
  if (checkoutAvailable === false) {
    el('member-description').textContent = unavailableMessage;
    return;
  }
  el('member-description').textContent = plan
    ? 'Sahkan keahlian anda untuk membuka troli dengan butiran daripada profil EWN anda.'
    : 'Log masuk dengan EWN untuk menyambung bayaran.';
}

function requestMember(plan, orderId) {
  selectedPlan = plan;
  trackingId = orderId;
  for (const link of planLinks) {
    link.closest('.plan').classList.toggle('selected', link.dataset.choose === (plan ?? 'personal'));
  }
  el('member-plan').textContent = plan ? plans[plan].name : '';
  el('member-plan').hidden = !plan;
  updateMemberDialog(plan);
  dialogError.hidden = true;

  if (!memberDialog.open) memberDialog.showModal();
}

for (const link of planLinks) {
  link.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    restoreMenuFocus = menu.contains(link);
    requestMember(link.dataset.choose);
  });
}

el('ewn-sign-in').addEventListener('click', continueWithMember);
memberDialog.addEventListener('close', () => {
  if (restoreMenuFocus) menuButton.focus({ preventScroll: true });
  restoreMenuFocus = false;
});

observeFloatingNav(document.querySelector('.nav'), document.querySelector('.topbar'));

document.querySelector('a[href="#soalan-tajaan"]').addEventListener('click', () => {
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

const requestedPlan = params.get('plan');
if (params.get('view') === 'orders') {
  const order = params.get('order');
  window.location.replace(path('order-status', isOrder(order) ? { order } : {}));
} else if (resumePayment) requestMember(undefined, params.get('order'));
else if (Object.hasOwn(plans, requestedPlan)) requestMember(requestedPlan);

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
  if (memberDialog.open) updateMemberDialog(selectedPlan);
}

checkCheckoutAvailability();
