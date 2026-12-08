// Notificações push (Web Push): o servidor avisa o celular ou o computador mesmo com o sistema fechado.
// As chaves (VAPID) vêm de VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY, ou são criadas na primeira vez e guardadas no banco.
// PUSH_TRANSPORT=console não envia nada: mostra a notificação no terminal (para testes).
import webpush from 'web-push';
import { dueReminders, reminderText, reminderUrl, wallNow, wallAt } from '../public/js/remindcalc.js';

const DEFAULT_TZ = 'America/Sao_Paulo';
const LATE_MAX_MIN = 60;      // com o servidor parado, um lembrete atrasado ainda vai até 1 hora depois
// A conferência roda no máximo a cada 25 segundos (PUSH_TICK_GAP_MS muda isso; os testes usam 0)
const TICK_GAP_MS = process.env.PUSH_TICK_GAP_MS ? Number(process.env.PUSH_TICK_GAP_MS) : 25e3;
const TTL_S = 4 * 3600;       // celular desligado: o aviso espera até 4 horas no serviço de push

// Só manda para os serviços de push dos navegadores (evita usar o servidor para chamar outros endereços)
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
export function validEndpoint(s) {
  if (typeof s !== 'string' || s.length > 1000) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
}
export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
export const validKey = (s, min, max) => typeof s === 'string' && s.length >= min && s.length <= max && /^[A-Za-z0-9_-]+={0,2}$/.test(s);

let vapid = null;
export async function vapidKeys(store) {
  if (vapid) return vapid;
  let keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    const saved = await store.metaOnce('vapid_keys', JSON.stringify(webpush.generateVAPIDKeys()));
    keys = JSON.parse(saved);
  }
  const from = process.env.VAPID_SUBJECT || process.env.SMTP_USER || '';
  const subject = /^(mailto:|https:\/\/)/.test(from) ? from : from.includes('@') ? `mailto:${from}` : 'mailto:demandas@example.com';
  vapid = { ...keys, subject };
  return vapid;
}

// Envia para um aparelho. Inscrição que não existe mais (404/410) sai do banco.
async function deliver(store, sub, payload) {
  if (process.env.PUSH_TRANSPORT === 'console') {
    console.log(`[push] para: ${sub.endpoint} | ${JSON.stringify(payload)}`);
    return true;
  }
  const v = await vapidKeys(store);
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { vapidDetails: { subject: v.subject, publicKey: v.publicKey, privateKey: v.privateKey }, TTL: TTL_S, urgency: 'high', timeout: 10000 },
    );
    return true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) await store.deletePushSub(sub.endpoint);
    else console.error(new Date().toISOString(), 'falha ao enviar push:', e.statusCode || '', e.body || e.message);
    return false;
  }
}

export async function sendTest(store, subs, name) {
  let ok = 0;
  for (const s of subs) {
    if (await deliver(store, s, {
      title: 'Notificações ativadas', body: `Tudo certo, ${name}: os lembretes vão chegar aqui mesmo com o sistema fechado.`,
      tag: `teste-${Date.now()}`, url: '/', test: true,
    })) ok++;
  }
  return ok;
}

// Confere os lembretes de quem tem aparelho inscrito e envia os que chegaram na hora.
// Roda a cada minuto no servidor local; na Vercel, quem chama é um agendador (GET /api/push/tick).
export async function runTick(store, now = new Date()) {
  if (!(await store.claimPushTick(now.getTime(), TICK_GAP_MS))) return { ok: true, skipped: true };
  const byUser = new Map();
  for (const s of await store.pushSubs()) {
    if (!byUser.has(s.user_id)) byUser.set(s.user_id, []);
    byUser.get(s.user_id).push(s);
  }
  let sent = 0;
  for (const [userId, subs] of byUser) {
    const tz = subs.map(s => s.tz).find(validTz) || DEFAULT_TZ;   // o do aparelho usado por último
    const wall = wallNow(tz, now);
    const nowW = wallAt(wall.date, wall.min);
    const items = await store.listItems(userId);
    for (const r of dueReminders(items, userId, wall)) {
      if (nowW - r.at > LATE_MAX_MIN) continue;
      if (!(await store.claimPushKey(userId, r.key))) continue;   // já foi enviado
      const { title, body, level } = reminderText(r, wall.date);
      const payload = { title, body, tag: r.key, url: reminderUrl(r.it, r.date), urgent: level >= 2 };
      for (const s of subs) if (await deliver(store, s, payload)) sent++;
    }
  }
  return { ok: true, sent };
}
