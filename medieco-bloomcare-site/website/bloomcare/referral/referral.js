import { initLocale } from "../locale.js";
import en from "./copy.js";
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


const $ = (id) => document.getElementById(id),
  ids = ["d", "a", "s", "b", "t", "q"];
const fmt = (n) => "RM" + Math.round(n).toLocaleString("en-MY");
const count = (n) => n.toLocaleString("en-MY");
let lastRows = [];
const val = (k) => Math.max(0, Math.floor(Number($(k + "-num").value) || 0));
function set(k, v) {
  $(k + "-num").value = v;
  $(k).value = v;
}
function max(k, v) {
  $(k + "-num").max = v;
  $(k).max = v;
  set(k, Math.min(val(k), v));
}
function sum(arr) {
  return arr.reduce((a, b) => a + b, 0);
}
function calculate() {
  max("d", 200);
  max("a", val("d"));
  max("s", 50);
  max("b", val("a") * val("s"));
  max("t", 50);
  max("q", 100);
  const d = val("d"),
    a = val("a"),
    s = val("s"),
    b = val("b"),
    t = val("t"),
    q = val("q") / 100;
  const raw = [d, a * s, b * t];
  const n = raw.map((x) => Math.floor(x * q));
  const rates = [15, 4, 1];
  const life = n.map((x, i) => x * rates[i] * 12);
  const monthly = sum(life) / 12;
  const annual = sum(life);
  const duration = Number($("schedule").value);
  const cohorts = Array.from({ length: 24 }, () => [0, 0, 0]);
  for (let l = 0; l < 3; l++) {
    for (let j = 0; j < duration; j++) {
      cohorts[j][l] =
        Math.floor(((j + 1) * n[l]) / duration) -
        Math.floor((j * n[l]) / duration);
    }
  }
  let balance = 0;
  const rows = cohorts.map((c, m) => {
    let earned = 0,
      pay = 0;
    for (let j = 0; j <= m; j++) {
      let age = m - j + 1;
      const monthRate = sum(cohorts[j].map((v, i) => v * rates[i]));
      if (age <= 12) earned += monthRate;
      if (age === 6 || age === 12) pay += monthRate * 6;
    }
    balance += earned - pay;
    return { m: m + 1, new: sum(c), earned, pay, balance };
  });
  lastRows = rows;
  const six1 = sum(rows.slice(0, 6).map((r) => r.pay)),
    six2 = sum(rows.slice(6, 12).map((r) => r.pay)),
    after = sum(rows.slice(12).map((r) => r.pay));
  $("annual").textContent = fmt(annual);
  $("year1").textContent = fmt(six1 + six2);
  $("monthly").textContent = fmt(monthly);
  $("network-count").textContent = count(sum(n));
  $("rawcount").textContent = count(sum(raw)) + " " + translate("pembelian dirancang");
  for (let i = 0; i < 3; i++) {
    $("l" + (i + 1) + "-pay").textContent = fmt(life[i]);
    $("l" + (i + 1) + "-label").textContent =
      count(n[i]) +
      " " +
      (i === 0
        ? translate("pelanggan langsung")
        : translate("pembelian Peringkat") + " " + (i + 1));
    $("l" + (i + 1) + "-detail").textContent =
      count(n[i]) +
      " × " +
      fmt(rates[i] * 12) +
      " / " +
      translate("tahun") +
      (i === 0 ? "" : i === 1 ? " · " + a + " × " + s : " · " + b + " × " + t);
  }
  $("six1").textContent = fmt(six1);
  $("six2").textContent = fmt(six2);
  $("after12").textContent = fmt(after);
  $("netcost").textContent =
    translate("Perbandingan harga pakej sendiri RM480") +
    ": " +
    (annual >= 480
      ? translate("lebihan ganjaran") + " " + fmt(annual - 480)
      : translate("kos bersih ilustrasi") + " " + fmt(480 - annual)) +
    " " +
    translate("sebelum kos/cukai. Bukan keuntungan yang dijamin.");
  $("months").innerHTML =
    rows
      .map(
        (r) =>
          `<tr><td>${translate("Bulan")} ${r.m}</td><td>${count(r.new)}</td><td>${fmt(r.earned)}</td><td style="font-weight:${r.pay ? 700 : 400};color:${r.pay ? "#9c4563" : "inherit"}">${fmt(r.pay)}</td><td>${fmt(r.balance)}</td></tr>`,
      )
      .join("") +
    `<tr class="total"><td>${translate("Jumlah")}</td><td>${count(sum(n))}</td><td>${fmt(annual)}</td><td>${fmt(sum(rows.map((r) => r.pay)))}</td><td>${fmt(balance)}</td></tr>`;
  draw(rows);
}
function draw(rows) {
  let peak = Math.max(1, ...rows.map((r) => Math.max(r.earned, r.pay)));
  let maxY =
    Math.ceil(peak / Math.pow(10, Math.floor(Math.log10(peak)))) *
    Math.pow(10, Math.floor(Math.log10(peak)));
  const left = 80,
    right = 10,
    top = 10,
    bottom = 34,
    w = 900 - left - right,
    h = 250 - top - bottom,
    unit = w / 24;
  let svg = "";
  for (let i = 0; i <= 4; i++) {
    const y = top + h - (h * i) / 4;
    svg += `<line x1="${left}" x2="${900 - right}" y1="${y}" y2="${y}" stroke="#eee0e4"/><text x="${left - 8}" y="${y + 4}" font-size="11" text-anchor="end" fill="#77676f">${fmt((maxY * i) / 4)}</text>`;
  }
  rows.forEach((r, i) => {
    let x = left + i * unit + 5;
    [r.earned, r.pay].forEach((v, j) => {
      let bh = (v / maxY) * h;
      svg += `<rect x="${x + (j * (unit - 9)) / 2}" y="${top + h - bh}" width="${(unit - 12) / 2}" height="${bh}" rx="2" fill="${j ? "#9c4563" : "#e5a9b9"}"><title>${translate("Bulan")} ${i + 1}: ${translate(j ? "Bayaran" : "Terakru")} ${fmt(v)}</title></rect>`;
    });
    if (i % 2 === 0 || i === 23)
      svg += `<text x="${left + i * unit + unit / 2}" y="${top + h + 18}" text-anchor="middle" font-size="10" fill="#77676f">${i + 1}</text>`;
  });
  svg += `<text x="${left + w / 2}" y="247" text-anchor="middle" font-size="11" fill="#77676f">${translate("Bulan")}</text>`;
  $("chart").innerHTML = svg;
}
ids.forEach((k) => {
  [$(k), $(k + "-num")].forEach((el) =>
    el.addEventListener("input", () => {
      set(
        k,
        Math.min(
          Number(el.max),
          Math.max(0, Math.floor(Number(el.value) || 0)),
        ),
      );
      document
        .querySelectorAll(".chip")
        .forEach((x) => x.classList.remove("active"));
      calculate();
    }),
  );
});
$("schedule").addEventListener("change", calculate);
const scenarios = {
  custom: [0, 0, 0, 0, 0, 100],
  starter: [3, 3, 3, 9, 3, 100],
  growth: [10, 3, 5, 4, 5, 100],
  network: [12, 2, 12, 2, 12, 100],
};
function preset(key) {
  const v = scenarios[key];
  ids.forEach((k, i) => {
    $(k + "-num").value = v[i];
  });
  $("schedule").value = "1";
  document
    .querySelectorAll(".chip")
    .forEach((x) => x.classList.toggle("active", x.dataset.preset === key));
  calculate();
}
document
  .querySelectorAll(".chip")
  .forEach((x) => x.addEventListener("click", () => preset(x.dataset.preset)));
$("reset").onclick = () => preset("starter");
$("export").onclick = () => {
  let csv =
    "Month,New qualifying purchases,Accrued reward (RM),Payout (RM),Unpaid balance (RM)\n" +
    lastRows
      .map((r) => [r.m, r.new, r.earned, r.pay, r.balance].join(","))
      .join("\n");
  const u = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = u;
  a.download = "BloomCare-projection.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
};
$("print-projection").onclick = () => window.print();
document.addEventListener("bloomcare:language", calculate);
calculate();
