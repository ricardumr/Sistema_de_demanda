// Notificações push: com elas ativadas, o servidor avisa este aparelho mesmo com o sistema fechado.
// Precisa de https (ou localhost). No iPhone, só funciona com o sistema adicionado à Tela de Início.
import { api } from './api.js';

const SHOWN_CACHE = 'demandas-avisos';
let regPromise = null;

export const secure = () => window.isSecureContext && 'serviceWorker' in navigator;
export const pushSupported = () => secure() && 'PushManager' in window && 'Notification' in window;
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const tz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

// O service worker recebe as notificações do servidor e mostra as da própria página
// (no Android, a página sozinha não consegue pôr aviso na barra de notificações)
export function registerSW() {
  if (!secure()) return Promise.resolve(null);
  regPromise ??= navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null);
  return regPromise;
}

const b64ToBytes = s => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
};
const sameKey = (buf, key) => {
  if (!buf) return false;
  const a = new Uint8Array(buf), b = b64ToBytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
};

export async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await registerSW();
  return reg ? reg.pushManager.getSubscription() : null;
}

// Liga neste aparelho: pede a permissão, inscreve no serviço de push do navegador e avisa o servidor
export async function enablePush() {
  if (!pushSupported()) throw new Error('Este navegador não aceita notificações push.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied'
      ? 'O navegador bloqueou as notificações deste site. Libere nas configurações do site (cadeado ao lado do endereço) e tente de novo.'
      : 'Permissão não concedida.');
  }
  const reg = await registerSW();
  if (!reg) throw new Error('Não foi possível preparar as notificações neste navegador.');
  const { publicKey } = await api('GET', '/api/push');
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, publicKey)) { await sub.unsubscribe(); sub = null; }
  if (!sub) {
    // Sem falar com o serviço de push (sem internet, ou navegador sem esse serviço) a inscrição pode ficar parada
    let timer;
    try {
      sub = await Promise.race([
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 45000); }),
      ]);
    } catch {
      throw new Error('O navegador não conseguiu falar com o serviço de notificações. Confira a internet e tente de novo. ' +
        'No Brave, ligue “Usar os serviços do Google para mensagens push” nas configurações.');
    } finally { clearTimeout(timer); }
  }
  return api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), tz: tz() });
}

// Desliga neste aparelho (o servidor para de mandar para cá)
export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  try { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }); } catch { /* sem conexão: o servidor apaga quando o envio falhar */ }
  await sub.unsubscribe().catch(() => {});
}

// Ao abrir o sistema: confirma para o servidor que este aparelho continua inscrito (e com qual fuso).
// Se as chaves do servidor mudaram, inscreve de novo.
export async function syncPush() {
  try {
    const sub = await currentSubscription();
    if (!sub || Notification.permission !== 'granted') return;
    const { publicKey } = await api('GET', '/api/push');
    if (!sameKey(sub.options?.applicationServerKey, publicKey)) { await sub.unsubscribe(); await enablePush(); return; }
    await api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), tz: tz() });
  } catch { /* tenta de novo na próxima vez */ }
}

// Marca um aviso como mostrado neste aparelho. A página e o service worker usam a mesma marcação,
// então o aviso que a página já mostrou não volta quando chega pelo push (e vice-versa).
export async function markShown(tag) {
  if (!tag || !('caches' in window)) return true;
  try {
    const c = await caches.open(SHOWN_CACHE);
    const req = `/__aviso/${encodeURIComponent(tag)}`;
    if (await c.match(req)) return false;
    await c.put(req, new Response(String(Date.now())));
    return true;
  } catch { return true; }
}

// Aviso do sistema (barra de notificações) mostrado pela página
export async function systemNotify(title, { body, tag, url, urgent }, onClick) {
  if (!('Notification' in window) || !window.isSecureContext || Notification.permission !== 'granted') return;
  if (!(await markShown(tag))) return;
  const opts = { body, tag, icon: '/icon-192.png', badge: '/badge-96.png', requireInteraction: !!urgent, data: { url } };
  const reg = await registerSW();
  if (reg) { await reg.showNotification(title, opts).catch(() => {}); return; }
  try {
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); onClick?.(); n.close(); };
  } catch { /* este navegador não permite: fica o aviso da página */ }
}
