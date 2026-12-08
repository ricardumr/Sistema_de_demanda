// API do sistema de demandas. O mesmo handler roda em dois lugares:
//   - na Vercel, como função (api/index.js), com o banco no Turso;
//   - no computador, pelo server.js, com o banco num arquivo SQLite.
import path from 'node:path';
import { openDb, dbConfigFromEnv } from './db.js';
import { Store, HttpError, isId } from './store.js';
import * as auth from './auth.js';
import * as mail from './mail.js';
import * as push from './push.js';
import { localToday } from '../public/js/recur.js';
import crypto from 'node:crypto';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data'));
const ON_VERCEL = !!process.env.VERCEL;

// Abre o banco uma vez por processo (na Vercel, uma vez por instância da função)
let storePromise = null;
export function getStore() {
  if (!storePromise) {
    storePromise = (async () => new Store(await openDb(dbConfigFromEnv(DATA_DIR))))();
    storePromise.catch(() => { storePromise = null; });   // tenta de novo na próxima requisição
  }
  return storePromise;
}

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/* =========================================================
 *  Utilitários HTTP
 * ======================================================= */
function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

function parseBody(text, limit) {
  if (Buffer.byteLength(text) > limit) throw new HttpError(413, 'Conteúdo grande demais.');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'JSON inválido.'); }
}

function readJson(req, limit) {
  // Na Vercel o corpo pode já vir lido em req.body
  let pre;
  try { pre = req.body; } catch { throw new HttpError(400, 'JSON inválido.'); }
  if (pre !== undefined && pre !== null) {
    if (Buffer.isBuffer(pre)) return parseBody(pre.toString('utf8'), limit);
    if (typeof pre === 'string') return parseBody(pre, limit);
    if (typeof pre === 'object') {
      if (Buffer.byteLength(JSON.stringify(pre)) > limit) throw new HttpError(413, 'Conteúdo grande demais.');
      return pre;
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, failed = false;
    req.on('data', c => {
      if (failed) return;
      size += c.length;
      if (size > limit) { failed = true; reject(new HttpError(413, 'Conteúdo grande demais.')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      try { resolve(parseBody(Buffer.concat(chunks).toString('utf8'), limit)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// Na Vercel o IP real vem no cabeçalho do proxy; no servidor local, da conexão
function clientIp(req) {
  if (ON_VERCEL) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return fwd || String(req.headers['x-real-ip'] || '') || '?';
  }
  return req.socket?.remoteAddress || '?';
}

const isHttps = req => req.socket?.encrypted || (ON_VERCEL && String(req.headers['x-forwarded-proto'] || 'https').startsWith('https'));

async function currentSession(store, req, res) {
  const token = auth.parseCookies(req.headers.cookie)[auth.COOKIE];
  if (!token) return null;
  const hash = auth.tokenHash(token);
  const s = await store.sessionByHash(hash);
  if (!s) return null;
  if (s.expires_at - Date.now() < auth.RENEW_BELOW_MS) {
    await store.renewSession(hash, Date.now() + auth.SESSION_MS);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, auth.SESSION_MS, isHttps(req)));
  }
  return { hash, user: store.selfUser(s) };
}

async function startSession(store, req, res, userId) {
  const token = auth.newToken();
  await store.createSession(userId, auth.tokenHash(token), Date.now() + auth.SESSION_MS);
  res.setHeader('Set-Cookie', auth.sessionCookie(token, auth.SESSION_MS, isHttps(req)));
}

function newUserFields(body) {
  const name = String(body.name || '').trim().slice(0, 80);
  const username = String(body.username || '').trim().toLowerCase();
  const email = auth.normEmail(body.email);
  const password = body.password;
  if (!name) throw new HttpError(400, 'Informe o nome.');
  if (!auth.validUsername(username)) throw new HttpError(400, 'Usuário: de 2 a 32 letras, números, ponto, hífen ou sublinhado, sem espaços.');
  if (!email) throw new HttpError(400, 'Informe seu email. Ele serve para confirmar a conta e recuperar a senha.');
  if (!auth.validEmail(email)) throw new HttpError(400, 'Email inválido. Confira o endereço.');
  if (!auth.validPassword(password)) throw new HttpError(400, 'A senha precisa ter pelo menos 6 caracteres.');
  return { name, username, email, passHash: auth.hashPassword(password) };
}

// O que a página precisa saber sobre a conta: os dados, se há envio de email
// (então a confirmação é obrigatória) e se já existe um código esperando para ser digitado
async function sessionInfo(store, userId) {
  const u = await store.userById(userId);
  const code = await store.getCode(userId, 'verify');
  return {
    user: store.selfUser(u),
    mail: mail.mailEnabled(),
    codePending: !!code && code.expires_at > Date.now(),
    codeEmail: code && code.expires_at > Date.now() ? code.email : null,
  };
}

const MESSAGES = { verify: (u, email, code) => mail.verifyMessage(u, email, code), reset: (u, email, code) => mail.resetMessage(u, code) };

// Gera um código novo, guarda o hash e envia por email. Respeita os limites de envio.
async function sendCode(store, user, purpose, email) {
  const key = `u:${user.id}`;
  if ((await store.attempts('mail', key, auth.MAIL_WINDOW_MS)).count >= auth.MAX_MAILS) {
    throw new HttpError(429, 'Muitos emails pedidos para esta conta. Tente de novo daqui a uma hora.');
  }
  const cur = await store.getCode(user.id, purpose);
  // Para o mesmo email, espera um pouco entre um pedido e outro (trocar o email não espera)
  if (cur && cur.email === email && Date.now() - cur.created_at < auth.RESEND_MS) {
    const s = Math.ceil((cur.created_at + auth.RESEND_MS - Date.now()) / 1000);
    throw new HttpError(429, `Aguarde ${s} segundos para pedir outro código.`);
  }
  const code = auth.newCode();
  await store.saveCode(user.id, purpose, email, auth.codeHash(user.id, purpose, code), auth.CODE_TTL_MS);
  await store.addAttempt('mail', key);
  try {
    await mail.sendMail(MESSAGES[purpose](user, email, code));
  } catch (e) {
    console.error(new Date().toISOString(), 'falha ao enviar email:', e?.message || e);
    await store.deleteCode(user.id, purpose);
    throw new HttpError(502, 'Não foi possível enviar o email agora. Confira o endereço ou tente de novo em alguns minutos.');
  }
}

// Confere o código digitado. Cada erro conta; depois de 5, o código deixa de valer.
async function checkCode(store, userId, purpose, code) {
  const row = await store.getCode(userId, purpose);
  if (!row || row.expires_at < Date.now()) throw new HttpError(400, 'O código expirou ou não foi pedido. Peça um novo.');
  const typed = String(code ?? '').replace(/\D/g, '');
  if (typed.length !== 6) throw new HttpError(400, 'Digite os 6 números do código.');
  if (auth.codeHash(userId, purpose, typed) !== row.code_hash) {
    await store.bumpCodeTries(userId, purpose);
    const left = auth.CODE_MAX_TRIES - row.tries - 1;
    if (left <= 0) {
      await store.deleteCode(userId, purpose);
      throw new HttpError(400, 'Código incorreto. Esse código não vale mais: peça um novo.');
    }
    throw new HttpError(400, `Código incorreto. ${left === 1 ? 'Resta 1 tentativa' : `Restam ${left} tentativas`}.`);
  }
  await store.deleteCode(userId, purpose);
  return row;
}

const itemId = p => {
  if (!isId(p.id)) throw new HttpError(404, 'Item não encontrado.');
  return p.id;
};
const userIdParam = p => {
  const n = Number(p.id);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Pessoa não encontrada.');
  return n;
};

/* =========================================================
 *  Rotas
 *  public: não exige login · mutates: roda em transação e sobe a versão (os outros navegadores atualizam)
 *  raw: a rota escreve a resposta sozinha
 * ======================================================= */
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({
  method, handler, ...opts,
  re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
});

// --- sessão ---
route('GET', '/api/session', async ({ session, store }) => {
  if (!session) throw Object.assign(new HttpError(401, 'Faça login.'), { extra: { setup: (await store.userCount()) === 0 } });
  return sessionInfo(store, session.user.id);
}, { public: true });

// Qualquer pessoa cria a própria conta; depois adiciona amigos para compartilhar demandas
route('POST', '/api/signup', async ({ req, body, res, store }) => {
  const key = clientIp(req);
  const { count } = await store.attempts('signup', key, auth.SIGNUP_WINDOW_MS);
  if (count >= auth.MAX_SIGNUPS) throw new HttpError(429, 'Muitas contas criadas deste aparelho. Tente de novo mais tarde.');
  const user = await store.createUser(newUserFields(body));
  await store.addAttempt('signup', key);
  await startSession(store, req, res, user.id);
  return sessionInfo(store, user.id);   // a página pede o código de confirmação em seguida
}, { public: true, mutates: true });

route('POST', '/api/login', async ({ req, res, body, store }) => {
  const key = clientIp(req);
  const { count, first } = await store.attempts('login', key, auth.LOGIN_WINDOW_MS);
  if (count >= auth.MAX_LOGIN_FAILS) {
    const wait = Math.max(1, Math.ceil((first + auth.LOGIN_WINDOW_MS - Date.now()) / 60e3));
    throw new HttpError(429, `Muitas tentativas erradas. Tente de novo em ${wait} min.`);
  }
  const row = await store.userByLogin(body.username);   // usuário ou email confirmado
  const ok = auth.verifyPassword(String(body.password || ''), row ? row.pass_hash : auth.DUMMY_HASH);
  if (!row || !ok) {
    await store.addAttempt('login', key);
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  await store.clearAttempts('login', key);
  await startSession(store, req, res, row.id);
  return sessionInfo(store, row.id);
}, { public: true });

// --- email da conta e "esqueci a senha" ---
// Envia o código de confirmação. Com `email`, troca o email a confirmar: quem ainda não tem email
// confirmado passa a usar este na hora; quem já tem continua com o antigo até confirmar o novo.
route('POST', '/api/email/code', async ({ body, session, store }) => {
  if (!mail.mailEnabled()) throw new HttpError(400, 'O envio de email não está configurado neste servidor.');
  const me = await store.userById(session.user.id);
  const verified = me.email_verified_at != null;
  let email = me.email;
  if (body.email != null && body.email !== '') {
    email = auth.normEmail(body.email);
    if (!auth.validEmail(email)) throw new HttpError(400, 'Email inválido. Confira o endereço.');
    if (await store.emailInUse(email, me.id)) throw new HttpError(409, 'Esse email já está confirmado em outra conta.');
  } else if (!verified) {
    // Sem email novo: reenvia para o que está esperando confirmação (ou o da conta)
    const pending = await store.getCode(me.id, 'verify');
    if (pending && pending.expires_at > Date.now()) email = pending.email;
  }
  if (!email) throw new HttpError(400, 'Informe seu email.');
  if (verified && email === me.email) throw new HttpError(400, 'Esse já é o seu email confirmado.');
  await sendCode(store, me, 'verify', email);
  if (!verified && email !== me.email) await store.setEmail(me.id, email);
  return sessionInfo(store, me.id);
}, { allowUnverified: true });

route('POST', '/api/email/verify', async ({ body, session, store }) => {
  const row = await checkCode(store, session.user.id, 'verify', body.code);
  await store.confirmEmail(session.user.id, row.email);
  return sessionInfo(store, session.user.id);
}, { allowUnverified: true });

// Pede o código para redefinir a senha. A resposta é sempre a mesma, exista a conta ou não.
route('POST', '/api/password/forgot', async ({ req, body, store }) => {
  if (!mail.mailEnabled()) {
    throw new HttpError(400, 'O envio de email não está configurado neste servidor. Peça para quem cuida do sistema gerar uma senha temporária.');
  }
  const login = String(body.login ?? '').trim();
  if (!login) throw new HttpError(400, 'Informe seu usuário ou email.');
  const key = clientIp(req);
  if ((await store.attempts('forgot', key, auth.FORGOT_WINDOW_MS)).count >= auth.MAX_FORGOT) {
    throw new HttpError(429, 'Muitos pedidos deste aparelho. Tente de novo mais tarde.');
  }
  await store.addAttempt('forgot', key);
  const u = await store.userByLogin(login);
  if (u && u.email && u.email_verified_at != null) {
    try { await sendCode(store, u, 'reset', u.email); } catch (e) { if (e.status !== 429) throw e; }
  }
  return { ok: true };
}, { public: true });

// Código certo: troca a senha, desconecta todos os aparelhos e já entra neste
route('POST', '/api/password/reset', async ({ req, res, body, store }) => {
  const key = clientIp(req);
  if ((await store.attempts('reset', key, auth.RESET_WINDOW_MS)).count >= auth.MAX_RESET_FAILS) {
    throw new HttpError(429, 'Muitos códigos errados deste aparelho. Tente de novo em 15 minutos.');
  }
  if (!auth.validPassword(body.password)) throw new HttpError(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
  const u = await store.userByLogin(body.login);
  try {
    if (!u) throw new HttpError(400, 'O código expirou ou não foi pedido. Peça um novo.');
    await checkCode(store, u.id, 'reset', body.code);
  } catch (e) {
    if (e instanceof HttpError) await store.addAttempt('reset', key);
    throw e;
  }
  await store.setPassword(u.id, auth.hashPassword(body.password));
  await store.deleteUserSessions(u.id);
  await startSession(store, req, res, u.id);
  return sessionInfo(store, u.id);
}, { public: true });

route('POST', '/api/logout', async ({ req, res, session, store }) => {
  if (session) await store.deleteSession(session.hash);
  res.setHeader('Set-Cookie', auth.clearCookie(isHttps(req)));
  return { ok: true };
}, { public: true });

// --- conta ---
route('PATCH', '/api/me', async ({ body, session, store }) => {
  const me = await store.userById(session.user.id);
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80);
    if (!name) throw new HttpError(400, 'Informe o nome.');
    await store.setName(me.id, name);
  }
  // Sem envio de email o email é só guardado; com envio, a troca passa pelo código (/api/email/code)
  if (typeof body.email === 'string' && !mail.mailEnabled()) {
    const email = auth.normEmail(body.email);
    if (email !== (me.email ?? '')) {
      if (!auth.validEmail(email)) throw new HttpError(400, 'Email inválido. Confira o endereço.');
      if (await store.emailInUse(email, me.id)) throw new HttpError(409, 'Esse email já está confirmado em outra conta.');
      await store.setEmail(me.id, email);
    }
  }
  if (body.newPassword) {
    if (!auth.verifyPassword(String(body.currentPassword || ''), me.pass_hash)) throw new HttpError(400, 'A senha atual está errada.');
    if (!auth.validPassword(body.newPassword)) throw new HttpError(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
    await store.setPassword(me.id, auth.hashPassword(body.newPassword));
    await store.deleteUserSessions(me.id, session.hash);   // desconecta os outros aparelhos
  }
  return { user: store.selfUser(await store.userById(me.id)) };
}, { mutates: true, allowUnverified: true });

// --- notificações push (lembretes com o sistema fechado) ---
route('GET', '/api/push', async ({ session, store }) => {
  const last = Number(await store.getMeta('push_tick')) || 0;
  return {
    publicKey: (await push.vapidKeys(store)).publicKey,
    devices: (await store.pushSubs(session.user.id)).length,
    // Na Vercel os lembretes dependem de um agendador chamando /api/push/tick; sem ele, nada é enviado
    scheduler: ON_VERCEL ? 'externo' : 'servidor',
    lastTick: last || null,
  };
});

route('POST', '/api/push/subscribe', async ({ body, session, store }) => {
  const s = body.subscription && typeof body.subscription === 'object' ? body.subscription : {};
  const keys = s.keys && typeof s.keys === 'object' ? s.keys : {};
  if (!push.validEndpoint(s.endpoint)) throw new HttpError(400, 'Este navegador usa um serviço de notificação desconhecido.');
  if (!push.validKey(keys.p256dh, 80, 100) || !push.validKey(keys.auth, 16, 32)) throw new HttpError(400, 'Inscrição de notificação inválida.');
  await store.savePushSub(session.user.id, { endpoint: s.endpoint, p256dh: keys.p256dh, auth: keys.auth }, push.validTz(body.tz) ? body.tz : '');
  return { ok: true, devices: (await store.pushSubs(session.user.id)).length };
});

route('POST', '/api/push/unsubscribe', async ({ body, session, store }) => {
  await store.deletePushSub(String(body.endpoint ?? ''), session.user.id);
  return { ok: true };
});

route('POST', '/api/push/test', async ({ body, session, store }) => {
  const key = `u:${session.user.id}`;
  if ((await store.attempts('pushtest', key, 3600e3)).count >= 10) throw new HttpError(429, 'Muitos testes seguidos. Tente de novo daqui a pouco.');
  await store.addAttempt('pushtest', key);
  const subs = (await store.pushSubs(session.user.id)).filter(s => !body.endpoint || s.endpoint === body.endpoint);
  if (!subs.length) throw new HttpError(400, 'Este aparelho não está com as notificações ativadas.');
  if (!(await push.sendTest(store, subs, session.user.name.split(/\s+/)[0]))) {
    throw new HttpError(502, 'Não foi possível enviar a notificação de teste. Desative e ative de novo neste aparelho.');
  }
  return { ok: true };
});

// Chamado a cada minuto por um agendador (na Vercel não há servidor rodando o tempo todo).
// Com CRON_SECRET definido, exige a chave: ?key=... ou o cabeçalho Authorization: Bearer ...
const sameSecret = (a, b) => crypto.timingSafeEqual(
  crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
route('GET', '/api/push/tick', async ({ req, url, store }) => {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('key') || '';
    if (!sameSecret(got, secret)) throw new HttpError(401, 'Chave do agendador incorreta.');
  }
  await store.maybePurge();
  return push.runTick(store);
}, { public: true });

// --- dados (só o que esta pessoa pode ver) ---
route('GET', '/api/data', async ({ session, store }) => {
  const me = session.user.id;
  await store.maybePurge();
  return {
    me: session.user,
    users: await store.visibleUsers(me),
    friends: await store.friends(me),
    requests: await store.friendRequests(me),
    items: await store.listItems(me),
    notes: await store.listNotes(me),
    completions: await store.completions(me, Date.now() - 120 * 864e5),
    version: await store.version(),
  };
});

// Os navegadores perguntam a cada poucos segundos: se o número mudou, buscam /api/data de novo
route('GET', '/api/version', async ({ store }) => ({ v: await store.version() }));

// --- amigos ---
route('POST', '/api/friends', ({ body, session, store }) => store.requestFriend(session.user.id, body.username), { mutates: true });
route('POST', '/api/friends/:id/accept', async ({ params, session, store }) => ({ user: await store.acceptFriend(session.user.id, userIdParam(params)) }), { mutates: true });
route('DELETE', '/api/friends/:id', async ({ params, session, store }) => { await store.removeFriend(session.user.id, userIdParam(params)); return { ok: true }; }, { mutates: true });

// --- itens ---
route('POST', '/api/items', async ({ body, session, store }) => ({ item: await store.createItem(body, session.user.id) }), { mutates: true });
route('PATCH', '/api/items/:id', ({ params, body, session, store }) => store.updateItem(itemId(params), body, session.user.id), { mutates: true });
route('DELETE', '/api/items/:id', async ({ params, session, store }) => { await store.deleteItem(itemId(params), session.user.id); return { ok: true }; }, { mutates: true });
route('POST', '/api/items/:id/restore', async ({ params, session, store }) => ({ item: await store.restoreItem(itemId(params), session.user.id) }), { mutates: true });
route('POST', '/api/items/:id/leave', async ({ params, session, store }) => { await store.leaveItem(itemId(params), session.user.id); return { ok: true }; }, { mutates: true });
route('POST', '/api/items/:id/undo-done', async ({ params, body, session, store }) => ({ item: await store.undoDone(itemId(params), body.prev, session.user.id) }), { mutates: true });
route('POST', '/api/items/:id/detach', ({ params, body, session, store }) => store.detach(itemId(params), body.date, body.fields, session.user.id), { mutates: true });
route('GET', '/api/items/:id/activity', ({ params, session, store }) => store.activity(itemId(params), session.user.id));
route('POST', '/api/items/:id/comments', async ({ params, body, session, store }) => ({ comment: await store.addComment(itemId(params), session.user.id, body.text) }), { mutates: true });
route('DELETE', '/api/comments/:id', async ({ params, session, store }) => { await store.deleteComment(params.id, session.user.id); return { ok: true }; }, { mutates: true });

// --- anotações soltas (de cada pessoa) ---
route('POST', '/api/notes', async ({ body, session, store }) => ({ note: await store.createNote(body, session.user.id) }), { mutates: true });
route('PATCH', '/api/notes/:id', async ({ params, body, session, store }) => ({ note: await store.updateNote(params.id, body, session.user.id) }), { mutates: true });
route('DELETE', '/api/notes/:id', async ({ params, session, store }) => { await store.deleteNote(params.id, session.user.id); return { ok: true }; }, { mutates: true });

// --- backup (só o que esta pessoa vê) ---
route('GET', '/api/export', async ({ res, session, store }) => {
  const body = JSON.stringify(await store.exportAll(session.user.id), null, 2);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="demandas-backup-${localToday()}.json"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}, { raw: true });
// Na Vercel o corpo da requisição tem limite de 4,5 MB
route('POST', '/api/import', ({ body, session, store }) => store.importAll(body, session.user.id), { mutates: true, limit: ON_VERCEL ? 4.4e6 : 30e6 });

async function route_(req, res, url) {
  const r = routes.find(x => x.method === req.method && x.re.test(url.pathname));
  if (!r) {
    const exists = routes.some(x => x.re.test(url.pathname));
    throw new HttpError(exists ? 405 : 404, exists ? 'Método não permitido.' : 'Rota não encontrada.');
  }
  const params = {};
  for (const [k, v] of Object.entries(url.pathname.match(r.re).groups || {})) {
    try { params[k] = decodeURIComponent(v); } catch { throw new HttpError(400, 'Endereço inválido.'); }
  }

  if (req.method !== 'GET') {
    // Proteção contra outro site tentando agir em nome de quem está logado
    const origin = req.headers.origin;
    if (origin) {
      let host = null;
      try { host = new URL(origin).host; } catch { /* inválido */ }
      const allowed = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean);
      if (!allowed.includes(host)) throw new HttpError(403, 'Origem não permitida.');
    }
    if (!String(req.headers['content-type'] || '').includes('application/json')) throw new HttpError(415, 'Envie os dados em JSON.');
  }

  const store = await getStore();
  const session = await currentSession(store, req, res);
  if (!r.public && !session) throw new HttpError(401, 'Sua sessão terminou. Entre de novo.');
  // Com envio de email configurado, só usa o sistema quem confirmou o email
  if (!r.public && !r.allowUnverified && !session.user.emailVerified && mail.mailEnabled()) {
    throw Object.assign(new HttpError(403, 'Confirme seu email para continuar.'), { extra: { verify: true } });
  }
  const body = req.method === 'GET' ? {} : await readJson(req, r.limit || 2e6);
  const ctx = { req, res, url, params, body, session, store };

  if (r.raw) return r.handler(ctx);
  if (r.mutates) {
    let version = 0;
    const out = await store.tx(async s => {
      const o = await r.handler({ ...ctx, store: s });
      version = await s.bumpVersion();
      return o;
    });
    // Quem fez a mudança já sabe a versão nova e não precisa buscar tudo de novo
    sendJson(res, 200, out ?? { ok: true }, { 'X-Version': String(version) });
    return;
  }
  sendJson(res, 200, (await r.handler(ctx)) ?? { ok: true });
}

// Ponto de entrada para requisições /api/*
export async function handleApi(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  try {
    const url = new URL(req.url, 'http://localhost');
    await route_(req, res, url);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(new Date().toISOString(), req.method, req.url, e);
    if (res.headersSent) { res.end(); return; }
    const msg = status === 500
      ? (/Banco não configurado/.test(e?.message) ? e.message : 'Erro interno no servidor.')
      : e.message;
    sendJson(res, status, { error: msg, ...(e.extra || {}) });
  }
}
