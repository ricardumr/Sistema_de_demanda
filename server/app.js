// API do sistema de demandas. O mesmo handler roda em dois lugares:
//   - na Vercel, como função (api/index.js), com o banco no Turso;
//   - no computador, pelo server.js, com o banco num arquivo SQLite.
import path from 'node:path';
import { openDb, dbConfigFromEnv } from './db.js';
import { Store, HttpError, isId } from './store.js';
import * as auth from './auth.js';
import { localToday } from '../public/js/recur.js';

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
  return { hash, user: { id: s.id, username: s.username, name: s.name } };
}

async function startSession(store, req, res, userId) {
  const token = auth.newToken();
  await store.createSession(userId, auth.tokenHash(token), Date.now() + auth.SESSION_MS);
  res.setHeader('Set-Cookie', auth.sessionCookie(token, auth.SESSION_MS, isHttps(req)));
}

function newUserFields(body) {
  const name = String(body.name || '').trim().slice(0, 80);
  const username = String(body.username || '').trim().toLowerCase();
  const password = body.password;
  if (!name) throw new HttpError(400, 'Informe o nome.');
  if (!auth.validUsername(username)) throw new HttpError(400, 'Usuário: de 2 a 32 letras, números, ponto, hífen ou sublinhado, sem espaços.');
  if (!auth.validPassword(password)) throw new HttpError(400, 'A senha precisa ter pelo menos 6 caracteres.');
  return { name, username, passHash: auth.hashPassword(password) };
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
  return { user: session.user };
}, { public: true });

// Qualquer pessoa cria a própria conta; depois adiciona amigos para compartilhar demandas
route('POST', '/api/signup', async ({ req, body, res, store }) => {
  const key = clientIp(req);
  const { count } = await store.attempts('signup', key, auth.SIGNUP_WINDOW_MS);
  if (count >= auth.MAX_SIGNUPS) throw new HttpError(429, 'Muitas contas criadas deste aparelho. Tente de novo mais tarde.');
  const user = await store.createUser(newUserFields(body));
  await store.addAttempt('signup', key);
  await startSession(store, req, res, user.id);
  return { user };
}, { public: true, mutates: true });

route('POST', '/api/login', async ({ req, res, body, store }) => {
  const key = clientIp(req);
  const { count, first } = await store.attempts('login', key, auth.LOGIN_WINDOW_MS);
  if (count >= auth.MAX_LOGIN_FAILS) {
    const wait = Math.max(1, Math.ceil((first + auth.LOGIN_WINDOW_MS - Date.now()) / 60e3));
    throw new HttpError(429, `Muitas tentativas erradas. Tente de novo em ${wait} min.`);
  }
  const row = await store.userByUsername(String(body.username || '').trim());
  const ok = auth.verifyPassword(String(body.password || ''), row ? row.pass_hash : auth.DUMMY_HASH);
  if (!row || !ok) {
    await store.addAttempt('login', key);
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  await store.clearAttempts('login', key);
  await startSession(store, req, res, row.id);
  return { user: store.publicUser(row) };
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
  if (body.newPassword) {
    if (!auth.verifyPassword(String(body.currentPassword || ''), me.pass_hash)) throw new HttpError(400, 'A senha atual está errada.');
    if (!auth.validPassword(body.newPassword)) throw new HttpError(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
    await store.setPassword(me.id, auth.hashPassword(body.newPassword));
    await store.deleteUserSessions(me.id, session.hash);   // desconecta os outros aparelhos
  }
  return { user: store.publicUser(await store.userById(me.id)) };
}, { mutates: true });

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
