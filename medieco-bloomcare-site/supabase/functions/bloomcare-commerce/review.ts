import { createCookies } from './cookies.ts';
import type { Member } from './ewn.ts';

const cookieName = '__Secure-bloomcare-review';
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export function createReview(serviceKey: string, expectedHash: string, expiresAt: number) {
  // A dedicated encryption key and cookie keep a test session separate
  // from the EWN session, even if a browser holds both.
  const key = crypto.subtle.importKey('raw', encoder.encode(serviceKey), 'HKDF', false, ['deriveKey'])
    .then(secret => crypto.subtle.deriveKey({
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('medieco-core'),
      info: encoder.encode('bloomcare-review-session-v1'),
    }, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  const { issue, read, clear } = createCookies(key);
  const readSession = (request: Request) => read<Member>(request, cookieName);

  return {
    readSession,
    clearSession: () => clear(cookieName),
    async authorize(request: Request, token: unknown) {
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
      const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
      let mismatch = 0;
      for (let i = 0; i < digest.length; i++) mismatch |= digest.charCodeAt(i) ^ expectedHash.charCodeAt(i);
      const remainingSeconds = Math.floor((expiresAt - Date.now()) / 1000);
      if (mismatch || remainingSeconds <= 0) return null;
      const member = await readSession(request) ?? {
        id: hex(crypto.getRandomValues(new Uint8Array(32))),
        name: 'Nur Contoh (Ujian BloomCare)',
        email: 'bloomcare-test@example.com',
        phone: '0120000000',
        address: '12, Jalan Contoh, 50000 Kuala Lumpur',
      };
      return issue(cookieName, member, Math.min(8 * 3600, remainingSeconds));
    },
  };
}
