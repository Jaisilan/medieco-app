import { createCookies } from './cookies.ts';
import type { Member } from './ewn.ts';

const cookieName = '__Secure-bloomcare-review';
export const sampleEmail = 'bloomcare-test@example.com';
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export function createReview(serviceKey: string) {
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
    async authorize(request: Request) {
      const member = await readSession(request) ?? {
        id: hex(crypto.getRandomValues(new Uint8Array(32))),
        name: 'Nur Contoh (Ujian BloomCare)',
        email: sampleEmail,
        phone: '0120000000',
        address: '12, Jalan Contoh, 50000 Kuala Lumpur',
      };
      return issue(cookieName, member, 8 * 3600);
    },
  };
}
