// Conversa com o servidor: chamadas JSON e avisos em tempo real (Server-Sent Events).
import { uid } from './util.js';

// Identifica esta aba: os avisos causados por ela mesma são ignorados
export const clientId = uid();

export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = fn => { onUnauthorized = fn; };

const NO_REDIRECT = ['/api/session', '/api/login', '/api/setup'];

export async function api(method, path, body, { keepalive = false } = {}) {
  const opts = { method, headers: { 'X-Client-Id': clientId }, credentials: 'same-origin', keepalive };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError(0, 'Sem conexão com o servidor. Verifique se ele está ligado.');
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    if (res.status === 401 && !NO_REDIRECT.includes(path)) onUnauthorized();
    throw new ApiError(res.status, data?.error || `Erro ${res.status}`, data);
  }
  return data;
}

export function connectEvents({ onChange, onStatus }) {
  const es = new EventSource('/api/events');
  es.addEventListener('change', e => {
    try { onChange(JSON.parse(e.data)); } catch { /* aviso malformado: ignora */ }
  });
  es.addEventListener('hello', () => onStatus(true));
  es.onerror = () => onStatus(false);
  return () => es.close();
}
