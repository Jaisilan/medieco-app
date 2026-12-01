import * as oidc from 'npm:openid-client@6.9.1';
import { asBytes, createCookies } from './cookies.ts';

const encoder = new TextEncoder();
const ewnCookie = '__Secure-bloomcare-session';
const loginCookie = '__Secure-bloomcare-login';

export type Member = {
  id: string;
  name: string;
  email: string;
  phone: string;
  address: string;
};

type Login = { verifier: string; state: string; nonce: string; destination: string };

export function createEwn({
  issuer, clientId, clientSecret, eligibilityClaim, eligibilityValue, cookieKey, siteOrigin,
}: Record<string, string>) {
  const raw = asBytes(cookieKey);
  if (raw.length !== 32) throw new Error('Invalid BloomCare session key');
  const { read, issue, clear } = createCookies(crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']));
  const redirectUri = new URL('/bloomcare/api/callback/', siteOrigin);
  let configuration: Promise<oidc.Configuration> | undefined;

  function getConfiguration() {
    configuration ??= oidc.discovery(new URL(issuer), clientId, clientSecret).catch(error => {
      configuration = undefined;
      throw error;
    });
    return configuration;
  }


  return {
    readSession: (request: Request) => read<Member>(request, ewnCookie),
    clearSession: () => clear(ewnCookie),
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
        return { destination: login.destination, cookie: clear(ewnCookie), denied: true };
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
      return { destination: login.destination, cookie: await issue(ewnCookie, member, 1800), denied: false };
    },
  };
}
