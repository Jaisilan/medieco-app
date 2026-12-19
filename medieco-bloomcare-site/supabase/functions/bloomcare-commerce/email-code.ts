import type { createCookies } from './cookies.ts';
import type { createStore } from './store.ts';

const encoder = new TextEncoder();
const codeLength = 6;
const codeLifetime = 600;
type Challenge = { id: string; email: string };
type Store = ReturnType<typeof createStore>;

export function normalizeEmail(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function verificationCode() {
  const range = 10 ** codeLength;
  const random = new Uint32Array(1);
  do crypto.getRandomValues(random); while (random[0] >= Math.floor(2 ** 32 / range) * range);
  return String(random[0] % range).padStart(codeLength, '0');
}

export function createEmailCode(cookieName: string, cookies: () => ReturnType<typeof createCookies>, key: () => Promise<CryptoKey>) {
  let proofKey: Promise<CryptoKey> | undefined;
  async function digest(...fields: string[]) {
    proofKey ??= key();
    const signature = await crypto.subtle.sign('HMAC', await proofKey, encoder.encode(JSON.stringify(fields)));
    return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  return {
    async issue(store: Store, value: unknown) {
      const email = normalizeEmail(value);
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'invalid_email';
      const id = crypto.randomUUID();
      const code = verificationCode();
      if (!await store.issueMemberCode(id, await digest('email', email), await digest(id, code))) return 'try_later';
      return { email, code, cookie: await cookies().issue(cookieName, { id, email }, codeLifetime) };
    },
    async claim(store: Store, request: Request, value: unknown) {
      const code = typeof value === 'string' ? value.trim() : '';
      if (!/^\d{6}$/.test(code)) return null;
      const challenge = await cookies().read<Challenge>(request, cookieName);
      if (!challenge || !await store.claimMemberCode(challenge.id, await digest(challenge.id, code))) return null;
      return challenge.email;
    },
  };
}
