const encoder = new TextEncoder();
const decoder = new TextDecoder();
const cookiePath = '/bloomcare/api';

export function asBytes(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export function createCookies(key: Promise<CryptoKey>) {
  function cookie(name: string, value: string, lifetime: number) {
    return `${name}=${value}; Path=${cookiePath}; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Lax`;
  }

  async function issue(name: string, data: object, lifetime: number) {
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

  return { issue, read, clear: (name: string) => cookie(name, '', 0) };
}
