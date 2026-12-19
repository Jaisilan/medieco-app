export const plans = {
  'self-annual': {
    name: 'Pakej Diri Sendiri · 12 bulan',
    englishName: 'Self Package · 12 months',
    count: 1, price: 384, months: 12, claims: [],
  },
  'self-split': {
    name: 'Pakej Diri Sendiri · Bulan 1–6',
    englishName: 'Self Package · Months 1–6',
    count: 1, price: 240, months: 6, claims: [],
  },
  'self-renewal': {
    name: 'Pakej Diri Sendiri · Bulan 7–12',
    englishName: 'Self Package · Months 7–12',
    count: 1, price: 168, months: 6, claims: [],
  },
  personal: {
    name: 'Untuk Diri Anda',
    englishName: 'For Yourself',
    count: 1,
    price: 480,
    claims: [['Tuntutan pakej peribadi (20%)', 96]],
  },
  sponsor: {
    name: 'Diri Anda + Tajaan',
    englishName: 'Yourself + Sponsorship',
    count: 2,
    price: 960,
    claims: [['Tuntutan pakej peribadi (65%)', 312], ['Tuntutan pakej tajaan (100%)', 480]],
  },
  referral: {
    name: 'Diri Anda + 2 Rujukan',
    englishName: 'Yourself + 2 Referrals',
    count: 1,
    price: 480,
    claims: [['Tuntutan melalui 2 rujukan (50%)', 240]],
  },
};

// Standard contents per monthly box. Staff record the customer's size and choices separately.
export const boxContents = [
  { name: 'Sanitary pads', quantity: 1 },
  { name: 'Heat patch', quantity: 1 },
  { name: 'Acne patch', quantity: 1 },
  { name: 'Intimate care wipes', quantity: 1 },
  { name: 'Moisturising face masks', quantity: 2 },
];

const ringgit = new Intl.NumberFormat('en-MY');
export const money = (amount) => `RM${ringgit.format(amount)}`;

export function totals(plan) {
  const claim = plan.claims.reduce((total, [, amount]) => total + amount, 0);
  return { claim, net: plan.price - claim };
}


export const brands = ['Kotex', 'Libresse', 'Laurier', 'Blood'];
export const boxes = [
  'Penjagaan lengkap',
  'Penjagaan haba tambahan',
  'Keselesaan waktu malam',
  'Perlindungan tuala wanita tambahan',
  'Haba tambahan & penjagaan waktu malam',
];

export function boxSelection(option, brand, secondBrand) {
  const number = Number(option);
  if (!Number.isInteger(number) || !boxes[number - 1] || !brands.includes(brand)) return null;
  if (number === 4 ? !brands.includes(secondBrand) || (brand === 'Blood' && secondBrand === 'Blood') : secondBrand) return null;

  const label = (name) => name === 'Blood' && (number === 4 || number === 5)
    ? 'Blood · Mudah Dicuci Corn Pads' : name;
  return {
    option: number,
    brands: number === 4 ? [brand, secondBrand] : [brand],
    label: boxes[number - 1],
    brandLabel: (number === 4 ? [brand, secondBrand] : [brand]).map(label).join(' / '),
  };
}
