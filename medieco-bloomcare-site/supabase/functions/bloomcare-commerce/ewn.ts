import * as oidc from 'npm:openid-client@6.9.1';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sessionCookie = '__Secure-bloomcare-session';
const loginCookie = '__Secure-bloomcare-login';
const cookiePath = '/bloomcare/api';

type Member = {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
};

type Login = { verifier: string; state: string; nonce: string; destination: string };

function asBytes(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export function createEwn({
  issuer, clientId, clientSecret, eligibilityClaim, eligibilityValue, cookieKey, siteOrigin,
}: Record<string, string>) {
  const raw = asBytes(cookieKey);
  if (raw.length !== 32) throw new Error('Invalid BloomCare session key');
  const key = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const redirectUri = new URL('/bloomcare/api/callback/', siteOrigin);
  let configuration: Promise<oidc.Configuration> | undefined;

  function getConfiguration() {
    configuration ??= oidc.discovery(new URL(issuer), clientId, clientSecret).catch(error => {
      configuration = undefined;
      throw error;
    });
    return configuration;
  }

  function cookie(name: string, value: string, lifetime: number) {
    return `${name}=${value}; Path=${cookiePath}; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Lax`;
  }

  async function issue(name: string, data: Login | Member, lifetime: number) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = encoder.encode(JSON.stringify({ ...data, expiresAt: Date.now() + lifetime * 1000 }));
    const buffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(name) }, await key, payload);
    const value = btoa(String.fromCharCode(...iv, ...new Uint8Array(buffer)));
    return cookie(name, value, lifetime);
  }

  async function read<T>(request: Request, name: string): Promise<T | null> {
    const prefix = name + '=';
    const match = request.headers.get('cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    if (!match || match.length > 4096) return null;
    try {
      const bytes = asBytes(match.slice(prefix.length));
      const payload = await crypto.subtle.decrypt({
        name: 'AES-GCM',
        iv: bytes.subarray(0, 12),
        additionalData: encoder.encode(name),
      }, await key, bytes.subarray(12));
      const data = JSON.parse(decoder.decode(payload));
      return data.expiresAt > Date.now() ? data : null;
    } catch {
      return null;
    }
  }

  return {
    readSession: (request: Request) => read<Member>(request, sessionCookie),
    clearSession: () => cookie(sessionCookie, '', 0),
    async begin(destination: string) {
      const config = await getConfiguration();
      const login = { verifier: oidc.randomPKCECodeVerifier(), state: oidc.randomState(), nonce: oidc.randomNonce(), destination };
      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri.href,
        scope: 'openid profile email phone address',
        code_challenge_method: 'S256',
        code_challenge: await oidc.calculatePKCECodeChallenge(login.verifier),
        nonce: login.nonce,
        state: login.state,
      });
      return { url, cookie: await issue(loginCookie, login, 600) };
    },

    async finish(request: Request, params: string) {
      const login = await read<Login>(request, loginCookie);
      if (!login) throw new Error('EWN sign-in session expired');
      const config = await getConfiguration();
      const currentUrl = new URL(redirectUri);
      currentUrl.search = params;
      const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: login.verifier,
        expectedState: login.state,
        expectedNonce: login.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('EWN subject missing');
      const profile = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
      const eligibility = profile[eligibilityClaim];
      if (!['boolean', 'string', 'number'].includes(typeof eligibility)
          || String(eligibility) !== eligibilityValue
          || profile.email_verified !== true
          || typeof profile.email !== 'string' || profile.email.length > 254
          || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) {
        return { destination: login.destination, cookie: cookie(sessionCookie, '', 0), denied: true };
      }

      const identity = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([claims.iss, claims.sub])));
      const field = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
      const address = profile.address;
      const member = {
        id: Array.from(new Uint8Array(identity), byte => byte.toString(16).padStart(2, '0')).join(''),
        name: field(profile.name, 120),
        email: profile.email,
        phone: field(profile.phone_number, 32),
        address: field(address?.formatted, 480) || [
          field(address?.street_address, 220), field(address?.postal_code, 16),
          field(address?.locality, 80), field(address?.region, 80),
        ].filter(Boolean).join(', '),
      };
      return { destination: login.destination, cookie: await issue(sessionCookie, member, 1800), denied: false };
    },
  };
}
