import { observeFloatingNav } from './floating-nav.js';
import { plans } from './catalog.js';
import { checkoutPath, readSession, saveSession } from './checkout-session.js';
import { orderPath } from './order-demo.js';

const el = (id) => document.getElementById(id);
const planLinks = document.querySelectorAll('[data-choose]');
const memberDialog = el('member-dialog');
const dialogError = el('member-error');
const menu = el('menu');
const menuButton = document.querySelector('.hamb');
const params = new URLSearchParams(window.location.search);
let selectedPlan;
let trackingId;
let restoreMenuFocus = false;

function continueWithMember() {
  try {
    if (selectedPlan) saveSession(selectedPlan, 'cart');
    else if (!readSession()) saveSession(null, 'tracking');
  } catch {
    dialogError.hidden = false;
    if (!memberDialog.open) memberDialog.showModal();
    return;
  }
  if (memberDialog.open) memberDialog.close();
  const destination = selectedPlan ? checkoutPath('cart', selectedPlan) : orderPath(trackingId);
  if (params.has('plan') || params.get('view') === 'orders') window.location.replace(destination);
  else window.location.assign(destination);
}

function requestMember(plan, orderId) {
  selectedPlan = plan;
  trackingId = orderId;
  for (const link of planLinks) {
    link.closest('.plan').classList.toggle('selected', link.dataset.choose === (plan ?? 'personal'));
  }
  el('member-plan').textContent = plan ? plans[plan].name : '';
  el('member-plan').hidden = !plan;
  el('member-description').textContent = plan
    ? 'Sahkan keahlian anda untuk membuka troli dengan butiran daripada profil EWN anda.'
    : 'Log masuk dengan EWN untuk melihat tempahan BloomCare anda.';
  dialogError.hidden = true;

  if (readSession()) continueWithMember();
  else memberDialog.showModal();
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
if (params.get('view') === 'orders') requestMember(undefined, params.get('order'));
else if (Object.hasOwn(plans, requestedPlan)) requestMember(requestedPlan);
