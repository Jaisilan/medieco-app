// Explicitly enable the public sandbox on a review deployment.
export const publicCheckoutTest = Deno.env.get('BLOOMCARE_PUBLIC_CHECKOUT_TEST') === 'true';
