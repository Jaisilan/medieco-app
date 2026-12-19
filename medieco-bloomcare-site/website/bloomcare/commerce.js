import { plans } from './catalog.js';

export const isPlan = (value) => Object.hasOwn(plans, value);
export const isOrder = (value) => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
export const el = (id) => document.getElementById(id);

export function path(page = '', params = {}) {
  const search = new URLSearchParams(params).toString();
  return `/bloomcare/${page ? page + '/' : ''}${search ? '?' + search : ''}`;
}

export function loginPath(next, params = {}) {
  return path('api/login', { next, ...params });
}

export async function api(route, { order, plan, body, query } = {}) {
  const params = { ...query, ...(order && { order }), ...(plan && { plan }) };
  const response = await fetch(path(`api/${route}`, params), {
    ...(body !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'checkout_error');
    error.status = response.status;
    throw error;
  }
  return data;
}

export function setupLogout(button) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await api('logout', { body: {} });
      window.location.replace(path());
    } catch {
      button.disabled = false;
      const status = el('checkout-alert');
      status.hidden = false;
      status.textContent = 'Log keluar tidak berjaya. Sila cuba lagi.';
    }
  });
}

export function publicReference(id) {
  return 'BC-' + id.replaceAll('-', '').slice(0, 16).toUpperCase();
}
