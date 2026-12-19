// The deployment can supply a short-lived hash to authorize a specific test run.
export const accessHash = Deno.env.get('BLOOMCARE_CHIP_SANDBOX_ACCESS_HASH') ?? '';
export const accessExpiresAt = Number(Deno.env.get('BLOOMCARE_CHIP_SANDBOX_ACCESS_EXPIRES_AT') ?? 0);
