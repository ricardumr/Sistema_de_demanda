// Confirmação de email e "esqueci a senha": sobe o servidor com MAIL_TRANSPORT=console,
// que mostra os emails no terminal, e lê os códigos de lá.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
let proc, base, dataDir;
let out = '';

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demandas-email-'));
  proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, MAIL_TRANSPORT: 'console', SMTP_HOST: '' },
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
  return async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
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

// Emails mostrados no terminal: [{ to, code, kind: 'verify' | 'reset' }]
function mails() {
  const re = /\[email\] para: (\S+) \| assunto: (\d{6}) é o seu código (de confirmação|para redefinir a senha)/g;
  return [...out.matchAll(re)].map(m => ({ to: m[1], code: m[2], kind: m[3] === 'de confirmação' ? 'verify' : 'reset' }));
}
const mailsTo = (to, kind) => mails().filter(m => m.to === to && m.kind === kind);

// Espera chegar mais um email para `to` (o terminal pode chegar um instante depois da resposta)
async function nextCode(to, kind, before) {
  for (let i = 0; i < 100; i++) {
    const list = mailsTo(to, kind);
    if (list.length > before) return list[list.length - 1].code;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`nenhum email (${kind}) chegou para ${to}`);
}
const wrongCode = code => String((Number(code) + 1) % 1e6).padStart(6, '0');

const ana = client();
const anaOutroAparelho = client();
const bruno = client();

test('conta nova só usa o sistema depois de confirmar o email', async () => {
  let r = await ana('POST', '/api/signup', { name: 'Ana Souza', username: 'ana', email: 'Ana@Exemplo.com', password: 'segredo1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.mail, true);
  assert.equal(r.data.user.email, 'ana@exemplo.com');
  assert.equal(r.data.user.emailVerified, false);
  assert.equal(r.data.codePending, false);

  r = await ana('GET', '/api/data');
  assert.equal(r.status, 403);
  assert.equal(r.data.verify, true);
  r = await ana('GET', '/api/version');
  assert.equal(r.status, 403, 'nem a checagem de versão passa');
  r = await ana('POST', '/api/items', { title: 'x' });
  assert.equal(r.status, 403);

  const n = mailsTo('ana@exemplo.com', 'verify').length;
  r = await ana('POST', '/api/email/code', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.codePending, true);
  assert.equal(r.data.codeEmail, 'ana@exemplo.com');
  const code = await nextCode('ana@exemplo.com', 'verify', n);

  r = await ana('POST', '/api/email/code', {});
  assert.equal(r.status, 429, 'reenviar para o mesmo email espera um minuto');
  assert.match(r.data.error, /Aguarde \d+ segundos/);

  r = await ana('POST', '/api/email/verify', { code: wrongCode(code) });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Restam 4 tentativas/);

  r = await ana('POST', '/api/email/verify', { code: 'abc' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /6 números/);

  r = await ana('POST', '/api/email/verify', { code });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.emailVerified, true);
  assert.equal(r.data.codePending, false);

  r = await ana('POST', '/api/email/verify', { code });
  assert.equal(r.status, 400, 'o código só vale uma vez');

  r = await ana('GET', '/api/data');
  assert.equal(r.status, 200);
  assert.equal(r.data.me.email, 'ana@exemplo.com');
});

test('entra com o email confirmado; ninguém cria conta com ele', async () => {
  let r = await anaOutroAparelho('POST', '/api/login', { username: 'ANA@exemplo.com', password: 'segredo1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'ana');
  assert.equal(r.data.user.emailVerified, true);

  r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', email: 'ana@exemplo.com', password: 'outrasenha' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Esqueci minha senha/);

  r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', email: 'sem-arroba', password: 'outrasenha' });
  assert.equal(r.status, 400);
  r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', password: 'outrasenha' });
  assert.equal(r.status, 400, 'email obrigatório');
});

test('quem ainda não confirmou pode trocar o email; 5 erros invalidam o código', async () => {
  let r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', email: 'bruno@errado.com', password: 'outrasenha' });
  assert.equal(r.status, 200);

  r = await bruno('POST', '/api/email/code', { email: 'ana@exemplo.com' });
  assert.equal(r.status, 409, 'não pega email confirmado de outra pessoa');

  const n = mailsTo('bruno@exemplo.com', 'verify').length;
  r = await bruno('POST', '/api/email/code', { email: 'Bruno@Exemplo.com' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, 'bruno@exemplo.com', 'sem email confirmado, passa a valer o novo na hora');
  assert.equal(r.data.codeEmail, 'bruno@exemplo.com');
  const code = await nextCode('bruno@exemplo.com', 'verify', n);
  assert.equal(mailsTo('bruno@errado.com', 'verify').length, 0);

  r = await bruno('GET', '/api/session');
  assert.equal(r.data.codePending, true, 'ao voltar, a página sabe que já há um código esperando');

  for (let i = 0; i < 4; i++) await bruno('POST', '/api/email/verify', { code: wrongCode(code) });
  r = await bruno('POST', '/api/email/verify', { code: wrongCode(code) });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /não vale mais/);
  r = await bruno('POST', '/api/email/verify', { code });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /expirou ou não foi pedido/);

  // Pede outro (trocar o código depois de invalidado não espera o minuto)
  const n2 = mailsTo('bruno@exemplo.com', 'verify').length;
  r = await bruno('POST', '/api/email/code', {});
  assert.equal(r.status, 200);
  const code2 = await nextCode('bruno@exemplo.com', 'verify', n2);
  r = await bruno('POST', '/api/email/verify', { code: code2 });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.emailVerified, true);
});

test('o email não aparece para amigos', async () => {
  let r = await ana('POST', '/api/friends', { username: 'bruno' });
  assert.equal(r.status, 200);
  const anaId = (await ana('GET', '/api/session')).data.user.id;
  r = await bruno('POST', `/api/friends/${anaId}/accept`, {});
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, undefined);

  r = await bruno('GET', '/api/data');
  const seen = r.data.users.find(u => u.id === anaId);
  assert.ok(seen, 'Bruno vê a Ana');
  assert.equal(seen.email, undefined);
  assert.equal(seen.emailVerified, undefined);
  assert.ok(!JSON.stringify(r.data).includes('ana@exemplo.com'));
});

test('esqueci a senha: código no email, troca a senha e desconecta os outros aparelhos', async () => {
  const anon = client();
  let r = await anon('POST', '/api/password/forgot', { login: 'ninguem' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true }, 'mesma resposta para conta que não existe');
  r = await anon('POST', '/api/password/forgot', { login: '' });
  assert.equal(r.status, 400);

  const n = mailsTo('ana@exemplo.com', 'reset').length;
  r = await anon('POST', '/api/password/forgot', { login: 'ana' });
  assert.deepEqual(r.data, { ok: true });
  const code = await nextCode('ana@exemplo.com', 'reset', n);

  r = await anon('POST', '/api/password/reset', { login: 'ana', code: wrongCode(code), password: 'novasenha' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Restam 4 tentativas/);
  r = await anon('POST', '/api/password/reset', { login: 'ana', code, password: '123' });
  assert.equal(r.status, 400, 'senha curta');
  r = await anon('POST', '/api/password/reset', { login: 'bruno', code, password: 'novasenha' });
  assert.equal(r.status, 400, 'o código da Ana não serve para o Bruno');

  r = await anon('POST', '/api/password/reset', { login: 'ana@exemplo.com', code, password: 'novasenha' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'ana');
  r = await anon('GET', '/api/data');
  assert.equal(r.status, 200, 'já entra depois de trocar');

  r = await ana('GET', '/api/data');
  assert.equal(r.status, 401, 'os outros aparelhos saem');
  r = await anaOutroAparelho('GET', '/api/data');
  assert.equal(r.status, 401);

  r = await ana('POST', '/api/login', { username: 'ana', password: 'segredo1' });
  assert.equal(r.status, 401, 'a senha antiga não vale mais');
  r = await ana('POST', '/api/login', { username: 'ana', password: 'novasenha' });
  assert.equal(r.status, 200);

  r = await anon('POST', '/api/password/reset', { login: 'ana', code, password: 'outra123' });
  assert.equal(r.status, 400, 'o código só vale uma vez');
});

test('trocar o email confirmado: o antigo vale até confirmar o novo', async () => {
  let r = await ana('POST', '/api/email/code', { email: 'ana@exemplo.com' });
  assert.equal(r.status, 400, 'já é o email dela');
  r = await ana('POST', '/api/email/code', { email: 'bruno@exemplo.com' });
  assert.equal(r.status, 409);

  const n = mailsTo('ana.nova@exemplo.com', 'verify').length;
  r = await ana('POST', '/api/email/code', { email: 'ana.nova@exemplo.com' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, 'ana@exemplo.com', 'continua com o antigo');
  assert.equal(r.data.user.emailVerified, true);
  assert.equal(r.data.codeEmail, 'ana.nova@exemplo.com');
  const code = await nextCode('ana.nova@exemplo.com', 'verify', n);

  r = await ana('GET', '/api/data');
  assert.equal(r.status, 200, 'pedir a troca não bloqueia o sistema');

  r = await ana('PATCH', '/api/me', { email: 'outro@exemplo.com' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, 'ana@exemplo.com', 'com envio de email, PATCH /api/me não troca o email');

  r = await ana('POST', '/api/email/verify', { code });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.email, 'ana.nova@exemplo.com');
  assert.equal(r.data.user.emailVerified, true);

  const anon = client();
  r = await anon('POST', '/api/login', { username: 'ana@exemplo.com', password: 'novasenha' });
  assert.equal(r.status, 401, 'o email antigo não entra mais');
  r = await anon('POST', '/api/login', { username: 'ana.nova@exemplo.com', password: 'novasenha' });
  assert.equal(r.status, 200);
});
