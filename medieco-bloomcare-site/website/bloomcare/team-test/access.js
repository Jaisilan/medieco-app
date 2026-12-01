import { api, el, path } from '../commerce.js';
import '../locale.js';

const token = new URLSearchParams(window.location.hash.slice(1)).get('invite');
window.history.replaceState(null, '', window.location.pathname);
const status = el('access-status');

async function unlock() {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    status.textContent = 'Buka pautan jemputan penuh untuk mengakses ujian.';
    return;
  }
  try {
    await api('team-access', { body: { token } });
    window.location.replace(path() + '#pelan');
  } catch {
    status.textContent = 'Jemputan ini tidak sah atau telah tamat tempoh.';
  }
}

unlock();
