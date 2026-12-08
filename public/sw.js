// Service worker: recebe as notificações push do servidor e mostra na barra de notificações,
// mesmo com o sistema fechado. Ao tocar no aviso, abre o sistema no item certo.
const SHOWN_CACHE = 'demandas-avisos';
const KEEP_MS = 4 * 864e5;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// A página e o service worker marcam os avisos já mostrados no mesmo lugar: um não repete o outro
async function markShown(tag) {
  if (!tag) return true;
  try {
    const c = await caches.open(SHOWN_CACHE);
    const req = `/__aviso/${encodeURIComponent(tag)}`;
    if (await c.match(req)) return false;
    await c.put(req, new Response(String(Date.now())));
    return true;
  } catch { return true; }
}

async function cleanShown() {
  try {
    const c = await caches.open(SHOWN_CACHE);
    for (const req of await c.keys()) {
      const r = await c.match(req);
      if (Date.now() - Number(await r.text()) > KEEP_MS) await c.delete(req);
    }
  } catch { /* sem problema */ }
}

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const fresh = d.test || await markShown(d.tag);
    // O navegador exige mostrar algo a cada push; se a página já mostrou este aviso, não toca de novo
    if (!fresh) {
      const open = await self.registration.getNotifications({ tag: d.tag });
      if (open.length) return;
    }
    await self.registration.showNotification(d.title || 'Demandas', {
      body: d.body || '',
      tag: d.tag || undefined,
      data: { url: d.url || '/' },
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      requireInteraction: !!d.urgent,
      silent: !fresh,
      vibrate: d.urgent ? [200, 100, 200, 100, 200] : [200, 100, 200],
    });
    if (Math.random() < 0.1) await cleanShown();
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => c.visibilityState === 'visible') || wins[0];
    if (w) {
      try { await w.focus(); } catch { /* o navegador pode não deixar */ }
      w.postMessage({ type: 'abrir', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});

// O navegador trocou a inscrição (raro): inscreve de novo e avisa o servidor
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    const r = await fetch('/api/push', { credentials: 'same-origin' });
    if (!r.ok) return;
    const { publicKey } = await r.json();
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (publicKey.length % 4)) % 4));
    const sub = await self.registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0)),
    });
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* sem fuso */ }
    await fetch('/api/push/subscribe', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON(), tz }),
    });
  })().catch(() => {}));
});
