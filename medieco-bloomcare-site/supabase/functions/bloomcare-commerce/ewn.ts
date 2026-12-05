import { createCookies } from './cookies.ts';
import type { Mailer } from './mail.ts';
import { createStore } from './store.ts';

const encoder = new TextEncoder();
const sessionCookie = '__Secure-bloomcare-session';
const challengeCookie = '__Secure-bloomcare-member-code';
const path = '/api/partner/members/lookup-by-email';
const urls = {
  staging: 'https://warisan-api.staging.ws' + path,
  production: 'https://core-api.ekosistem-warisan-negara.my' + path,
};

type Environment = keyof typeof urls;
type Challenge = { id: string; email: string };
type Member = { id: string; name: string; email: string; phone: string; address: string; environment: Environment };

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const asHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const normalizeEmail = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';

const verificationCodeLength = 6;

function verificationCode() {
  const range = 10 ** verificationCodeLength;
  const random = new Uint32Array(1);
  do crypto.getRandomValues(random); while (random[0] >= Math.floor(2 ** 32 / range) * range);
  return String(random[0] % range).padStart(verificationCodeLength, '0');
}

export function createEwn({ environment, key, serviceKey, siteOrigin, mailer }: {
  environment: Environment;
  key: string;
  serviceKey: string;
  siteOrigin: string;
  mailer: Mailer;
}) {
  const available = Object.hasOwn(urls, environment) && Boolean(key && serviceKey && mailer.available);
  let cookies: ReturnType<typeof createCookies> | undefined;
  let proofKey: Promise<CryptoKey> | undefined;

  async function deriveKey(usage: string, algorithm: AesKeyGenParams | HmacKeyGenParams, operations: KeyUsage[]) {
    const secret = await crypto.subtle.importKey('raw', encoder.encode(serviceKey), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256',
      salt: encoder.encode('medieco-warisan'),
      info: encoder.encode(`${environment}:${siteOrigin}:${usage}`),
    }, secret, algorithm, false, operations);
  }

  function cookieJar() {
    return cookies ??= createCookies(deriveKey('cookies', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']));
  }

  async function digest(...fields: string[]) {
    proofKey ??= deriveKey('verification', { name: 'HMAC', hash: 'SHA-256' }, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', await proofKey, encoder.encode(JSON.stringify(fields)));
    return asHex(new Uint8Array(signature));
  }

  async function lookup(email: string): Promise<Member | 'not_registered' | 'member_ineligible'> {
    const response = await fetch(urls[environment], {
      method: 'POST',
      redirect: 'error',
      headers: { 'X-Partner-Secret': key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      console.error('Warisan member lookup HTTP status', response.status);
      throw new Error('Warisan member lookup unavailable');
    }
    const { type, data } = await response.json();
    if (type !== 'success' || typeof data?.member_found !== 'boolean') throw new Error('Unexpected Warisan response');
    if (!data.member_found) return 'not_registered';
    const memberId = text(data.member_id, 128);
    if (!memberId || normalizeEmail(data.email) !== email) throw new Error('Unexpected Warisan member');
    const status = data.member_status;
    if (status === 'inactive' || status === 'pending_deletion') return 'member_ineligible';
    if (status !== 'active' && status !== 'onboarding') throw new Error('Unexpected Warisan status');

    const identity = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(['warisan-partner', environment, memberId])));
    return {
      id: asHex(new Uint8Array(identity)), name: text(data.name, 120), email,
      phone: text(data.phone, 32), address: '', environment,
    };
  }

  return {
    available,
    async readSession(request: Request) {
      if (!available) return null;
      const member = await cookieJar().read<Member>(request, sessionCookie);
      return member?.environment === environment ? member : null;
    },
    clearSession: () => cookieJar().clear(sessionCookie),
    async start(store: ReturnType<typeof createStore>, value: unknown, verificationPage: URL) {
      const email = normalizeEmail(value);
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'invalid_email';
      const id = crypto.randomUUID();
      const code = verificationCode();
      if (!await store.issueMemberCode(id, await digest('email', email), await digest(id, code))) return 'try_later';

      const message = [
        'Kod pengesahan BloomCare / BloomCare verification code',
        code,
        'Kod ini sah selama 10 minit. / This code expires in 10 minutes.',
      ];
      if (verificationPage.search) {
        verificationPage.hash = new URLSearchParams({ 'verification-code': code }).toString();
        message.push(
          'Isi kod di BloomCare / Fill in the code on BloomCare',
          verificationPage.href,
          'Buka pautan dalam pelayar yang anda gunakan untuk meminta kod. / Open this link in the browser where you requested the code.',
        );
      }
      message.push('Jika anda tidak meminta kod ini, abaikan e-mel ini. / If you did not request this code, you can ignore this email.');
      await mailer.send(email, 'BloomCare · Kod pengesahan / Verification code', message.join('\n\n'));
      return { cookie: await cookieJar().issue(challengeCookie, { id, email }, 600) };
    },
    async finish(store: ReturnType<typeof createStore>, request: Request, value: unknown) {
      const code = text(value, verificationCodeLength + 1);
      if (code.length !== verificationCodeLength || !/^\d+$/.test(code)) return 'invalid_code';
      const challenge = await cookieJar().read<Challenge>(request, challengeCookie);
      if (!challenge || !await store.claimMemberCode(challenge.id, await digest(challenge.id, code))) return 'invalid_code';
      const member = await lookup(challenge.email);
      if (typeof member === 'string') return member;
      return { cookie: await cookieJar().issue(sessionCookie, member, 1800) };
    },
  };
}
