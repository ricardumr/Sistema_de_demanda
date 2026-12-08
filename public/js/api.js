// Conversa com o servidor: chamadas JSON e verificação periódica de novidades.
// (Na Vercel não dá para manter uma conexão aberta o tempo todo; a página pergunta a cada poucos segundos.)

export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = fn => { onUnauthorized = fn; };
// 403 com { verify: true }: a conta precisa confirmar o email antes de usar o sistema
let onVerifyNeeded = () => {};
export const setVerifyHandler = fn => { onVerifyNeeded = fn; };

const NO_REDIRECT = ['/api/session', '/api/login', '/api/signup', '/api/password/forgot', '/api/password/reset'];

// Versão dos dados que esta aba já tem. Sobe quando ela mesma muda algo (o servidor manda X-Version).
let knownVersion = 0;
export const setKnownVersion = v => { knownVersion = Number(v) || 0; };

export async function api(method, path, body, { keepalive = false } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin', keepalive };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError(0, 'Sem conexão com o servidor. Verifique a internet ou se o servidor está ligado.');
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    if (res.status === 401 && !NO_REDIRECT.includes(path)) onUnauthorized();
    if (res.status === 403 && data?.verify) onVerifyNeeded();
    throw new ApiError(res.status, data?.error || `Erro ${res.status}`, data);
  }
  // Mudança feita por esta aba: se ninguém mais mudou nada no meio, já estamos em dia
  const v = Number(res.headers.get('X-Version'));
  if (v && v === knownVersion + 1) knownVersion = v;
  return data;
}

const POLL_MS = 5000;

// Pergunta a versão a cada 5 s (só com a aba visível). Se mudou, chama onChange.
export function startPolling({ onChange, onStatus }) {
  let timer = null, stopped = false, busy = false;

  async function check() {
    if (stopped || busy || document.hidden) return;
    busy = true;
    try {
      const r = await fetch('/api/version', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) { onUnauthorized(); return; }
      if (r.status === 403) { onVerifyNeeded(); return; }
      if (!r.ok) throw new Error(String(r.status));
      const { v } = await r.json();
      onStatus(true);
      if (Number(v) !== knownVersion) onChange();
    } catch {
      onStatus(false);
    } finally {
      busy = false;
    }
  }

  const schedule = () => { clearInterval(timer); timer = setInterval(check, POLL_MS); };
  const onVisible = () => { if (!document.hidden) { check(); schedule(); } else clearInterval(timer); };
  const onFocus = () => check();
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onFocus);
  schedule();

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('online', onFocus);
  };
}
