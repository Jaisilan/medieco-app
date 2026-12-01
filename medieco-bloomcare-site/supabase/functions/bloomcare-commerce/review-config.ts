// The deployment may supply an expiring SHA-256 digest. The invite itself
// stays out of the codebase and the Edge Function.
export const reviewInviteHash = Deno.env.get('BLOOMCARE_REVIEW_INVITE_HASH') ?? '';
export const reviewExpiresAt = Number(Deno.env.get('BLOOMCARE_REVIEW_EXPIRES_AT') ?? '0');
