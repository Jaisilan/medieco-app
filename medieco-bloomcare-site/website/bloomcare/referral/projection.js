const rates = [15, 4, 1];
const payoutDelay = 2;
const rewardMonths = 12;
const sum = values => values.reduce((total, value) => total + value, 0);

export function calculateProjection({ directSales, level2Sales, level3Sales, months, mode }) {
  const sales = [];
  const active = [0, 0, 0];

  for (let month = 0; month < months; month++) {
    active[0] += directSales;
    const indirect = mode === 'duplicate' ? active[0] * level2Sales : level2Sales;
    active[1] += indirect;
    const extended = mode === 'duplicate' ? active[1] * level3Sales : level3Sales;
    active[2] += extended;
    sales.push([directSales, indirect, extended]);
  }

  function earnedByLevel(month) {
    const amounts = [0, 0, 0];
    for (let saleMonth = Math.max(0, month - rewardMonths); saleMonth < Math.min(month, months); saleMonth++) {
      sales[saleMonth].forEach((count, level) => {
        amounts[level] += count * rates[level];
      });
    }
    return amounts;
  }

  const rows = [];
  let cumulativePaid = 0;
  let cumulativeSales = 0;
  for (let month = 1; month <= months + payoutDelay + rewardMonths; month++) {
    const newSales = sales[month - 1] ?? [0, 0, 0];
    const networkSales = sum(newSales);
    const earned = sum(earnedByLevel(month));
    const payouts = earnedByLevel(month - payoutDelay);
    const paid = sum(payouts);
    cumulativePaid += paid;
    cumulativeSales += networkSales;
    rows.push({ month, newSales, networkSales, cumulativeSales, earned, payouts, paid, cumulativePaid });
  }

  const levelTotals = active.map((count, level) => count * rates[level] * rewardMonths);
  const total = sum(levelTotals);
  const during = rows[months - 1].cumulativePaid;
  const paidRows = rows.filter(row => row.paid > 0);
  const peak = Math.max(0, ...rows.map(row => row.paid));

  return {
    months, rows, active, levelTotals, total, during, after: total - during, networkSales: cumulativeSales,
    first: paidRows[0]?.month, last: paidRows.at(-1)?.month, peak,
    peakMonth: paidRows.find(row => row.paid === peak)?.month,
  };
}
