// Notificações push: sobe o servidor com PUSH_TRANSPORT=console, que mostra as notificações
// no terminal em vez de enviar, e confere inscrição, teste e envio dos lembretes na hora.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addDays, fromMin } from '../public/js/recur.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SECRET = 'chave-do-agendador';
let proc, base, dataDir;
let out = '';

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demandas-push-'));
  proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, SMTP_HOST: '', MAIL_TRANSPORT: '',
      PUSH_TRANSPORT: 'console', PUSH_TICK_GAP_MS: '0', CRON_SECRET: SECRET, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise((resolve, reject) => {
    proc.stdout.on('data', d => {
      out += d;
      const m = out.match(/http:\/\/localhost:(\d+)/);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    proc.stderr.on('data', d => { out += d; });
    proc.on('exit', code => reject(new Error(`servidor saiu (${code}): ${out}`)));
  });
});

after(() => {
  proc?.kill();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows pode segurar o arquivo por um instante */ }
});

function client() {
  let cookie = '';
  return async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}

// Notificações mostradas no terminal: [{ to, payload }]
const pushes = () => [...out.matchAll(/\[push\] para: (\S+) \| (.+)/g)].map(m => ({ to: m[1], payload: JSON.parse(m[2]) }));
async function waitPushes(n) {
  for (let i = 0; i < 100 && pushes().length < n; i++) await new Promise(r => setTimeout(r, 20));
  return pushes();
}

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/aparelho-da-ana';
const KEYS = { p256dh: 'B' + 'A'.repeat(86), auth: 'c'.repeat(22) };
const ana = client();
const bruno = client();

test('inscrição: só serviços de push conhecidos e chaves válidas', async () => {
  let r = await ana('POST', '/api/signup', { name: 'Ana Souza', username: 'ana', email: 'ana@exemplo.com', password: 'segredo1' });
  assert.equal(r.status, 200);

  r = await ana('GET', '/api/push');
  assert.equal(r.status, 200);
  assert.match(r.data.publicKey, /^[A-Za-z0-9_-]{87}$/, 'chave pública VAPID criada e guardada no banco');
  assert.equal(r.data.devices, 0);
  assert.equal(r.data.scheduler, 'servidor');
  const key1 = r.data.publicKey;
  assert.equal((await ana('GET', '/api/push')).data.publicKey, key1, 'a mesma chave nas próximas vezes');

  for (const endpoint of ['https://exemplo.com/push', 'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x', 'nada']) {
    r = await ana('POST', '/api/push/subscribe', { subscription: { endpoint, keys: KEYS }, tz: 'UTC' });
    assert.equal(r.status, 400, `recusa ${endpoint}`);
  }
  r = await ana('POST', '/api/push/subscribe', { subscription: { endpoint: ENDPOINT, keys: { ...KEYS, auth: 'x' } } });
  assert.equal(r.status, 400, 'chave curta');

  r = await ana('POST', '/api/push/subscribe', { subscription: { endpoint: ENDPOINT, keys: KEYS }, tz: 'UTC' });
  assert.equal(r.status, 200);
  assert.equal(r.data.devices, 1);
  r = await ana('POST', '/api/push/subscribe', { subscription: { endpoint: ENDPOINT, keys: KEYS }, tz: 'UTC' });
  assert.equal(r.data.devices, 1, 'inscrever de novo não duplica');

  const anon = client();
  r = await anon('GET', '/api/push');
  assert.equal(r.status, 401);
});

test('notificação de teste vai para o aparelho', async () => {
  const n = pushes().length;
  const r = await ana('POST', '/api/push/test', { endpoint: ENDPOINT });
  assert.equal(r.status, 200);
  const list = await waitPushes(n + 1);
  const p = list[list.length - 1];
  assert.equal(p.to, ENDPOINT);
  assert.equal(p.payload.test, true);
  assert.match(p.payload.body, /Ana/);
});

test('o agendador exige a chave e envia o lembrete na hora, uma vez só', async () => {
  // Reunião daqui a 5 minutos (no fuso UTC do aparelho), com aviso 15 minutos antes: já está na hora
  const now = new Date();
  let min = now.getUTCHours() * 60 + now.getUTCMinutes() + 5;
  let date = now.toISOString().slice(0, 10);
  if (min >= 1440) { min -= 1440; date = addDays(date, 1); }
  let r = await ana('POST', '/api/items', { kind: 'reuniao', title: 'Reunião com fornecedor', date, start: fromMin(min), remind: 15, location: 'Sala 2' });
  assert.equal(r.status, 200);
  const id = r.data.item.id;
  const tag = `${id}|${date}|${fromMin(min)}|15`;   // mesma chave do aviso da página
  const sentFor = () => pushes().filter(p => p.payload.tag === tag);

  r = await fetch(`${base}/api/push/tick`);
  assert.equal(r.status, 401, 'sem a chave');
  r = await fetch(`${base}/api/push/tick?key=errada`);
  assert.equal(r.status, 401);

  // (o próprio servidor também confere a cada minuto: pode ter enviado antes desta chamada)
  r = await fetch(`${base}/api/push/tick?key=${SECRET}`);
  assert.equal(r.status, 200);
  assert.ok((await r.json()).sent <= 1);
  for (let i = 0; i < 100 && !sentFor().length; i++) await new Promise(res => setTimeout(res, 20));
  assert.equal(sentFor().length, 1);
  const p = sentFor()[0].payload;
  assert.equal(p.title, 'Reunião com fornecedor');
  assert.match(p.body, /às \d\d:\d\d · Sala 2$/);
  assert.equal(p.url, `/?abrir=${id}&dia=${date}`);

  r = await fetch(`${base}/api/push/tick`, { headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).sent, 0, 'não repete');
  assert.equal(sentFor().length, 1);
});

test('outra pessoa não desinscreve o aparelho alheio; se entrar nele e ativar, ele passa a ser dela', async () => {
  let r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', email: 'bruno@exemplo.com', password: 'outrasenha' });
  assert.equal(r.status, 200);
  r = await bruno('POST', '/api/push/unsubscribe', { endpoint: ENDPOINT });
  assert.equal(r.status, 200);
  assert.equal((await ana('GET', '/api/push')).data.devices, 1, 'continua da Ana');

  r = await bruno('POST', '/api/push/subscribe', { subscription: { endpoint: ENDPOINT, keys: KEYS }, tz: 'America/Sao_Paulo' });
  assert.equal(r.status, 200);
  assert.equal((await ana('GET', '/api/push')).data.devices, 0);
  assert.equal((await bruno('GET', '/api/push')).data.devices, 1);

  r = await bruno('POST', '/api/push/unsubscribe', { endpoint: ENDPOINT });
  assert.equal((await bruno('GET', '/api/push')).data.devices, 0);
  r = await bruno('POST', '/api/push/test', {});
  assert.equal(r.status, 400, 'sem aparelho inscrito');
});

test('arquivos do service worker e ícones', async () => {
  for (const [file, type] of [['/sw.js', /javascript/], ['/icon-192.png', /image\/png/], ['/badge-96.png', /image\/png/]]) {
    const r = await fetch(base + file);
    assert.equal(r.status, 200, file);
    assert.match(r.headers.get('content-type'), type);
  }
});
