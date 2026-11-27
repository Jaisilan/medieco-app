const plans = {
  personal: {
    name: 'Untuk Diri Anda',
    count: 1,
    price: 480,
    claims: [['Tuntutan pakej peribadi (20%)', 96]],
  },
  sponsor: {
    name: 'Diri Anda + Tajaan',
    count: 2,
    price: 960,
    claims: [['Tuntutan pakej peribadi (65%)', 312], ['Tuntutan pakej tajaan (100%)', 480]],
  },
  referral: {
    name: 'Diri Anda + 2 Rujukan',
    count: 1,
    price: 480,
    claims: [['Tuntutan melalui 2 rujukan (50%)', 240]],
  },
};

const el = (id) => document.getElementById(id);
const ringgit = new Intl.NumberFormat('en-MY');
const money = (amount) => `RM${ringgit.format(amount)}`;
const planButtons = document.querySelectorAll('[data-choose]');
const dialog = el('modal');
const menu = el('menu');
const menuButton = document.querySelector('.hamb');
let selected = 'personal';

function totals(plan) {
  const claim = plan.claims.reduce((total, [, amount]) => total + amount, 0);
  return { claim, net: plan.price - claim };
}

function summaryRow(label, amount, isClaim = false) {
  const row = document.createElement('div');
  row.className = isClaim ? 'money-row positive' : 'money-row';
  const name = document.createElement('span');
  name.textContent = label;
  const value = document.createElement('b');
  value.textContent = money(amount);
  row.append(name, value);
  return row;
}

function render() {
  const plan = plans[selected];
  const { claim, net } = totals(plan);

  for (const button of planButtons) {
    const active = button.dataset.choose === selected;
    button.closest('.plan').classList.toggle('selected', active);
    button.textContent = active ? 'Pelan Dipilih' : 'Pilih Pelan Ini';
    button.setAttribute('aria-pressed', String(active));
  }

  el('sum-title').textContent = plan.name;
  el('sum-desc').textContent = `${plan.count} pakej · 12 bulan penjagaan`;
  el('sum-rows').replaceChildren(
    summaryRow('Harga pakej', plan.price),
    summaryRow('Jumlah tuntutan berpotensi', claim),
    ...plan.claims.map(([label, amount]) => summaryRow(label, amount, true)),
  );
  el('sum-due').textContent = money(plan.price);
  el('sum-net').textContent = money(net);
}

for (const button of planButtons) {
  button.addEventListener('click', () => {
    selected = button.dataset.choose;
    render();
    el('tempahan').scrollIntoView({ block: 'start' });
  });
}

el('preview-order').addEventListener('click', () => {
  const plan = plans[selected];
  const { claim, net } = totals(plan);
  el('modal-plan').textContent = plan.name;
  el('modal-due').textContent = money(plan.price);
  el('modal-claim').textContent = money(claim);
  el('modal-net').textContent = money(net);
  dialog.showModal();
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

render();
