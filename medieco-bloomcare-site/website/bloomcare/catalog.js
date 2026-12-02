export const plans = {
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
