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
let publicTest = false;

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
    await api('session').catch(async error => {
      if (error.message !== 'test_session_required') throw error;
      await api('test-session', { body: {} });
    });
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
  if (publicTest) {
    el('member-title').textContent = 'Mod ujian BloomCare';
    el('member-description').textContent = plan
      ? 'Teruskan dengan profil EWN contoh untuk mencuba checkout CHIP.'
      : 'Lihat tempahan ujian dalam pelayar ini.';
    el('ewn-sign-in').textContent = plan ? 'Teruskan ke troli ujian' : 'Lihat tempahan ujian';
    return;
  }
  el('member-description').textContent = plan
    ? 'Sahkan keahlian anda untuk membuka troli dengan butiran daripada profil EWN anda.'
    : resumePayment ? 'Log masuk dengan EWN untuk menyambung bayaran.'
      : 'Log masuk dengan EWN untuk melihat tempahan BloomCare anda.';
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

for (const link of document.querySelectorAll('[data-choose], [data-track-order]')) {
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
if (params.get('view') === 'orders' || resumePayment) requestMember(undefined, params.get('order'));
else if (Object.hasOwn(plans, requestedPlan)) requestMember(requestedPlan);

if (params.has('signin')) {
  const notice = el('sign-in-notice');
  notice.textContent = params.get('signin') === 'ineligible'
    ? 'Keahlian EWN anda belum layak untuk membuat tempahan BloomCare.'
    : 'Log masuk EWN tidak berjaya. Sila cuba lagi.';
  notice.hidden = false;
}

api('checkout-mode').then(({ review }) => {
  publicTest = review;
  el('public-test-notice').hidden = !publicTest;
  if (memberDialog.open) updateMemberDialog(selectedPlan);
}).catch(() => {});
