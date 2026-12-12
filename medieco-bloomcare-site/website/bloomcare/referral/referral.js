import { initLocale } from "../locale.js";
import en from "./copy.js?v=monthly-payouts";
import { calculateProjection } from "./projection.js";
import { observeFloatingNav } from "../floating-nav.js";

const { t: translate } = initLocale({ en });

const menu = document.querySelector("#referral-menu");
const menuButton = document.querySelector(".referral-menu-toggle");
observeFloatingNav(document.querySelector(".nav"), document.querySelector(".top"));

function setMenu(open, restoreFocus = false) {
  menu.classList.toggle("open", open);
  menuButton.setAttribute("aria-expanded", String(open));
  if (restoreFocus) menuButton.focus({ preventScroll: true });
}

menuButton.addEventListener("click", () => setMenu(!menu.classList.contains("open")));
menu.addEventListener("click", (event) => {
  if (event.target.closest("a") && menu.classList.contains("open")) setMenu(false, true);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.classList.contains("open")) setMenu(false, true);
});

const $ = id => document.getElementById(id);
const form = $('projection-settings');
const inputs = ['sales-l1', 'sales-l2', 'sales-l3', 'selling-months'].map($);
const number = new Intl.NumberFormat('en-MY');
const compact = new Intl.NumberFormat('en-MY', { notation: 'compact', maximumFractionDigits: 1 });
const money = value => 'RM' + number.format(value);
const monthLabel = month => month ? translate('Bulan') + ' ' + number.format(month) : '—';

let current;

function drawChart({ rows, months }) {
  const left = 73;
  const right = 884;
  const top = 16;
  const bottom = 216;
  const widthPerMonth = (right - left) / rows.length;
  const peak = Math.max(1, ...rows.map(row => Math.max(row.earned, row.paid)));
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4));
  const step = Math.max(1, Math.ceil(peak / (4 * magnitude)) * magnitude);
  const max = 4 * step;
  const x = index => left + (index + 0.5) * widthPerMonth;
  const y = amount => bottom - (amount / max) * (bottom - top);
  const endOfSelling = left + months * widthPerMonth;
  const gap = Math.ceil(rows.length / 12);
  let chart = `<rect x="${endOfSelling}" y="${top}" width="${right - endOfSelling}" height="${bottom - top}" fill="#e8f4ef"/>`;

  for (let index = 0; index <= 4; index++) {
    const amount = index * step;
    const position = y(amount);
    chart += `<line x1="${left}" x2="${right}" y1="${position}" y2="${position}" stroke="#eee0e4"/>
      <text x="${left - 8}" y="${position + 4}" text-anchor="end" font-size="11" fill="#77676f">RM${compact.format(amount)}</text>`;
  }

  const barWidth = Math.min(20, widthPerMonth * 0.65);
  rows.forEach((row, index) => {
    chart += `<rect x="${x(index) - barWidth / 2}" y="${y(row.paid)}" width="${barWidth}" height="${bottom - y(row.paid)}" rx="2" fill="#9c4563"/>`;
    if (index === 0 || index === rows.length - 1 || row.month % gap === 0) {
      chart += `<text x="${x(index)}" y="${bottom + 17}" text-anchor="middle" font-size="10" fill="#77676f">${row.month}</text>`;
    }
  });
  chart += `<polyline points="${rows.map((row, index) => `${x(index)},${y(row.earned)}`).join(' ')}"
    stroke="#947786" stroke-width="2" stroke-dasharray="5 4" fill="none"/>
    <line x1="${endOfSelling}" x2="${endOfSelling}" y1="${top}" y2="${bottom}" stroke="#658f7e" stroke-dasharray="4 4"/>
    <text x="${(left + right) / 2}" y="250" text-anchor="middle" font-size="11" fill="#77676f">${translate('Bulan')}</text>`;
  rows.forEach((row, index) => {
    chart += `<rect x="${left + index * widthPerMonth}" y="${top}" width="${widthPerMonth}" height="${bottom - top}" fill="transparent">
      <title>${monthLabel(row.month)} · ${translate('Ganjaran terakru')} ${money(row.earned)} · ${translate('Bayaran diterima')} ${money(row.paid)}</title></rect>`;
  });
  $('chart').innerHTML = chart;
}

function breakdown(row) {
  return [
    ...row.newSales, row.networkSales, row.cumulativeSales, row.earned,
    ...row.payouts, row.paid, row.cumulativePaid,
  ];
}

function totals(projection) {
  return [
    ...projection.active, projection.networkSales, projection.networkSales, projection.total,
    ...projection.levelTotals, projection.total, projection.total,
  ];
}

function render() {
  const mode = $('sales-mode').value;
  $('label-l2').textContent = translate(mode === 'duplicate'
    ? 'Jualan bulanan setiap ahli Peringkat 1'
    : 'Jumlah jualan baharu Peringkat 2 sebulan');
  $('label-l3').textContent = translate(mode === 'duplicate'
    ? 'Jualan bulanan setiap ahli Peringkat 2'
    : 'Jumlah jualan baharu Peringkat 3 sebulan');
  $('mode-help').textContent = translate(mode === 'duplicate'
    ? 'Setiap ahli sedia ada dan ahli baharu menjual setiap bulan, termasuk bulan mereka menyertai rangkaian.'
    : 'Masukkan jumlah jualan baharu setiap peringkat sebulan. Rangkaian kekal pada jumlah jualan yang anda masukkan.');

  const valid = inputs.every(input => input.validity.valid);
  $('projection-error').hidden = valid;
  $('projection-results').hidden = !valid;
  $('projection-breakdown').hidden = !valid;
  if (!valid) {
    current = null;
    return;
  }

  const [directSales, level2Sales, level3Sales, months] = inputs.map(input => input.valueAsNumber);
  current = calculateProjection({ directSales, level2Sales, level3Sales, months, mode });
  const { rows, total, during, after, active, networkSales, peak, peakMonth, first, last, levelTotals } = current;
  $('projection-total').textContent = money(total);
  $('projection-during').textContent = money(during);
  $('projection-after').textContent = money(after);
  $('projection-peak').textContent = money(peak);
  $('projection-peak-month').textContent = monthLabel(peakMonth);
  $('projection-direct').textContent = number.format(active[0]);
  $('projection-network').textContent = number.format(networkSales);
  $('first-payout').textContent = monthLabel(first);
  $('last-selling-month').textContent = monthLabel(months);
  $('last-payout').textContent = monthLabel(last);
  $('projection-duration').textContent = number.format(rows.length) + ' ' + translate('bulan unjuran');

  $('projection-levels').innerHTML = levelTotals.map((value, level) =>
    `<div><small>${translate('Peringkat')} ${level + 1} · ${number.format(active[level])} ${translate('jualan')}</small><b>${money(value)}</b></div>`
  ).join('');

  const years = [];
  for (let start = 0; start < rows.length; start += 12) {
    const slice = rows.slice(start, start + 12);
    const paid = slice.reduce((total, row) => total + row.paid, 0);
    years.push(`<div><small>${translate('Tahun')} ${start / 12 + 1} · ${monthLabel(start + 1)}–${start + slice.length}</small><b>${money(paid)}</b></div>`);
  }
  $('projection-years').innerHTML = years.join('');

  $('projection-rows').innerHTML = rows.map(row => {
    const classes = [
      row.month > months && 'after-selling',
      row.month === months && 'selling-end',
      row.month === peakMonth && 'peak-payout',
    ].filter(Boolean).join(' ');
    return `<tr class="${classes}"><th scope="row">${row.month}</th>${breakdown(row).map(value => `<td>${number.format(value)}</td>`).join('')}</tr>`;
  }).join('');
  $('projection-totals').innerHTML =
    `<tr><th scope="row">${translate('Jumlah')}</th>${totals(current).map(value => `<td>${number.format(value)}</td>`).join('')}</tr>`;
  drawChart(current);
}

form.addEventListener('input', render);
form.addEventListener('submit', event => event.preventDefault());
$('reset-projection').addEventListener('click', () => {
  form.reset();
  render();
});
$('print-projection').addEventListener('click', () => window.print());
$('export-projection').addEventListener('click', () => {
  if (!current) return;
  const labels = [...$('projection-column-labels').cells].map(cell => cell.textContent.trim());
  const rows = [
    labels,
    ...current.rows.map(row => [row.month, ...breakdown(row)]),
    [translate('Jumlah'), ...totals(current)],
  ];
  const csv = rows.map(row => row.join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'BloomCare_Earnings_Projection.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.addEventListener('bloomcare:language', render);
render();
