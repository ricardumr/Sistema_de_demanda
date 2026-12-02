// Servidor do sistema de demandas.
//   node server.js                 inicia (porta 3030; use PORT=xxxx para mudar)
//   node server.js --abrir         inicia e abre o navegador
//   node server.js usuarios        lista os usuários
//   node server.js senha <usuario> gera uma senha temporária para quem esqueceu
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { openDb } from './server/db.js';
import { Store, HttpError, isId } from './server/store.js';
import * as auth from './server/auth.js';
import { localToday } from './public/js/recur.js';

const ROOT = import.meta.dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const DB_FILE = path.join(DATA_DIR, 'demandas.db');
const PORT = process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : 3030;
const HOST = process.env.HOST || '0.0.0.0';
const KEEP_BACKUPS = 14;

const db = openDb(DB_FILE);
const store = new Store(db);

/* =========================================================
 *  Comandos de terminal
 * ======================================================= */
const args = process.argv.slice(2);
const [cmd, arg] = args.filter(a => !a.startsWith('--'));

if (cmd === 'usuarios') {
  const list = store.users();
  if (!list.length) console.log('Nenhum usuário ainda. Abra o sistema no navegador para criar o primeiro.');
  for (const u of list) console.log(`  ${u.username.padEnd(20)} ${u.name}`);
  process.exit(0);
}
if (cmd === 'senha') {
  const u = arg && store.userByUsername(arg);
  if (!u) {
    console.error(`Usuário "${arg || ''}" não encontrado. Veja a lista com: node server.js usuarios`);
    process.exit(1);
  }
  const pw = auth.tempPassword();
  store.setPassword(u.id, auth.hashPassword(pw));
  store.deleteUserSessions(u.id);
  console.log(`Nova senha de ${u.name} (${u.username}): ${pw}`);
  console.log('Entre com ela e troque em Menu › Minha conta.');
  process.exit(0);
}
if (cmd) {
  console.error(`Comando desconhecido: ${cmd}. Use "usuarios" ou "senha <usuario>".`);
  process.exit(1);
}

/* =========================================================
 *  Tempo real (Server-Sent Events): avisa os navegadores abertos
 * ======================================================= */
const clients = new Set();

function broadcast(payload) {
  const msg = `event: change\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const c of clients) c.res.write(msg);
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();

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

function readJson(req, limit) {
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
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

const clientIp = req => req.socket.remoteAddress || '?';

function currentSession(req, res) {
  const token = auth.parseCookies(req.headers.cookie)[auth.COOKIE];
  if (!token) return null;
  const hash = auth.tokenHash(token);
  const s = store.sessionByHash(hash);
  if (!s) return null;
  if (s.expires_at - Date.now() < auth.RENEW_BELOW_MS) {
    const exp = Date.now() + auth.SESSION_MS;
    store.renewSession(hash, exp);
    res.setHeader('Set-Cookie', auth.sessionCookie(token, auth.SESSION_MS));
  }
  return { hash, user: { id: s.id, username: s.username, name: s.name } };
}

function startSession(res, userId) {
  const token = auth.newToken();
  store.createSession(userId, auth.tokenHash(token), Date.now() + auth.SESSION_MS);
  res.setHeader('Set-Cookie', auth.sessionCookie(token, auth.SESSION_MS));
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

/* =========================================================
 *  Rotas da API
 *  public: não exige login · mutates: roda em transação e avisa os outros navegadores
 *  raw: a rota escreve a resposta sozinha
 * ======================================================= */
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({
  method, handler, ...opts,
  re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
});

// --- sessão ---
route('GET', '/api/session', ({ session }) => {
  if (!session) throw Object.assign(new HttpError(401, 'Faça login.'), { extra: { setup: store.userCount() === 0 } });
  return { user: session.user };
}, { public: true });

route('POST', '/api/setup', ({ body, res }) => {
  if (store.userCount() > 0) throw new HttpError(403, 'O sistema já tem usuários. Entre com o seu login.');
  const user = store.createUser(newUserFields(body));
  startSession(res, user.id);
  return { user };
}, { public: true, mutates: true });

route('POST', '/api/login', ({ req, res, body }) => {
  const key = clientIp(req);
  const wait = auth.loginWaitMinutes(key);
  if (wait) throw new HttpError(429, `Muitas tentativas erradas. Tente de novo em ${wait} min.`);
  const row = store.userByUsername(String(body.username || '').trim());
  const ok = auth.verifyPassword(String(body.password || ''), row ? row.pass_hash : auth.DUMMY_HASH);
  if (!row || !ok) {
    auth.loginFailed(key);
    throw new HttpError(401, 'Usuário ou senha incorretos.');
  }
  auth.loginSucceeded(key);
  startSession(res, row.id);
  return { user: store.publicUser(row) };
}, { public: true });

route('POST', '/api/logout', ({ res, session }) => {
  if (session) store.deleteSession(session.hash);
  res.setHeader('Set-Cookie', auth.clearCookie());
  return { ok: true };
}, { public: true });

// --- usuários ---
route('POST', '/api/users', ({ body }) => ({ user: store.createUser(newUserFields(body)) }), { mutates: true });

route('PATCH', '/api/me', ({ body, session }) => {
  const me = store.userById(session.user.id);
  if (typeof body.name === 'string') {
    const name = body.name.trim().slice(0, 80);
    if (!name) throw new HttpError(400, 'Informe o nome.');
    store.setName(me.id, name);
  }
  if (body.newPassword) {
    if (!auth.verifyPassword(String(body.currentPassword || ''), me.pass_hash)) throw new HttpError(400, 'A senha atual está errada.');
    if (!auth.validPassword(body.newPassword)) throw new HttpError(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
    store.setPassword(me.id, auth.hashPassword(body.newPassword));
    store.deleteUserSessions(me.id, session.hash);   // desconecta os outros aparelhos
  }
  return { user: store.publicUser(store.userById(me.id)) };
}, { mutates: true });

// --- dados ---
route('GET', '/api/data', ({ session }) => ({
  me: session.user,
  users: store.users(),
  items: store.listItems(),
  notes: store.listNotes(),
  completions: store.completions(Date.now() - 120 * 864e5),
  version: store.version(),
}));

// --- itens ---
route('POST', '/api/items', ({ body, session }) => ({ item: store.createItem(body, session.user.id) }), { mutates: true });
route('PATCH', '/api/items/:id', ({ params, body, session }) => store.updateItem(itemId(params), body, session.user.id), { mutates: true });
route('DELETE', '/api/items/:id', ({ params, session }) => { store.deleteItem(itemId(params), session.user.id); return { ok: true }; }, { mutates: true });
route('POST', '/api/items/:id/restore', ({ params, session }) => ({ item: store.restoreItem(itemId(params), session.user.id) }), { mutates: true });
route('POST', '/api/items/:id/undo-done', ({ params, body, session }) => ({ item: store.undoDone(itemId(params), body.prev, session.user.id) }), { mutates: true });
route('POST', '/api/items/:id/detach', ({ params, body, session }) => store.detach(itemId(params), body.date, body.fields, session.user.id), { mutates: true });
route('GET', '/api/items/:id/activity', ({ params }) => store.activity(itemId(params)));
route('POST', '/api/items/:id/comments', ({ params, body, session }) => ({ comment: store.addComment(itemId(params), session.user.id, body.text) }), { mutates: true });
route('DELETE', '/api/comments/:id', ({ params, session }) => { store.deleteComment(params.id, session.user.id); return { ok: true }; }, { mutates: true });

// --- anotações soltas ---
route('POST', '/api/notes', ({ body, session }) => ({ note: store.createNote(body, session.user.id) }), { mutates: true });
route('PATCH', '/api/notes/:id', ({ params, body }) => ({ note: store.updateNote(params.id, body) }), { mutates: true });
route('DELETE', '/api/notes/:id', ({ params }) => { store.deleteNote(params.id); return { ok: true }; }, { mutates: true });

// --- backup ---
route('GET', '/api/export', ({ res }) => {
  const body = JSON.stringify(store.exportAll(), null, 2);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="demandas-backup-${localToday()}.json"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}, { raw: true });
route('POST', '/api/import', ({ body, session }) => store.importAll(body, session.user.id), { mutates: true, limit: 30e6 });

// --- tempo real ---
route('GET', '/api/events', ({ req, res }) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ v: store.version() })}\n\n`);
  const client = { res };
  clients.add(client);
  req.on('close', () => clients.delete(client));
}, { raw: true });

async function handleApi(req, res, url) {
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
      if (host !== req.headers.host) throw new HttpError(403, 'Origem não permitida.');
    }
    if (!String(req.headers['content-type'] || '').includes('application/json')) throw new HttpError(415, 'Envie os dados em JSON.');
  }

  const session = currentSession(req, res);
  if (!r.public && !session) throw new HttpError(401, 'Sua sessão terminou. Entre de novo.');
  const body = req.method === 'GET' ? {} : await readJson(req, r.limit || 2e6);
  const ctx = { req, res, url, params, body, session };

  if (r.raw) return r.handler(ctx);
  let out;
  if (r.mutates) {
    out = store.tx(() => {
      const o = r.handler(ctx);
      store.bumpVersion();
      return o;
    });
    broadcast({ v: store.version(), client: String(req.headers['x-client-id'] || ''), user: session?.user.id ?? null });
  } else {
    out = r.handler(ctx);
  }
  sendJson(res, 200, out ?? { ok: true });
}

/* =========================================================
 *  Arquivos do site (pasta public/)
 * ======================================================= */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }
  if (p === '/') p = '/index.html';
  const file = path.join(PUBLIC, path.normalize(p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
      return;
    }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      ETag: etag,
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

/* =========================================================
 *  Servidor
 * ======================================================= */
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(new Date().toISOString(), req.method, req.url, e);
    if (res.headersSent) { res.end(); return; }
    sendJson(res, status, { error: status === 500 ? 'Erro interno no servidor.' : e.message, ...(e.extra || {}) });
  }
});

/* =========================================================
 *  Backup automático do banco (data/backups): um arquivo por dia,
 *  regravado a cada hora; guarda os últimos 14 dias
 * ======================================================= */
let lastBackupVersion = -1;
function dailyBackup() {
  try {
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `demandas-${localToday()}.db`);
    const version = store.version();
    if (version !== lastBackupVersion || !fs.existsSync(file)) {
      const tmp = `${file}.tmp`;
      fs.rmSync(tmp, { force: true });
      db.exec(`VACUUM INTO '${tmp.replace(/\\/g, '/').replace(/'/g, "''")}'`);
      fs.renameSync(tmp, file);
      lastBackupVersion = version;
    }
    const old = fs.readdirSync(dir).filter(f => /^demandas-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) fs.unlinkSync(path.join(dir, f));
  } catch (e) {
    console.error('Falha no backup automático:', e.message);
  }
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

function openBrowser(url) {
  const [bin, binArgs] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(bin, binArgs, { detached: true, stdio: 'ignore' }).unref(); } catch { /* sem navegador: tudo bem */ }
}

store.purge();
dailyBackup();
setInterval(() => { dailyBackup(); store.purge(); }, 3600e3).unref();

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.error(`A porta ${PORT} já está em uso. O sistema já está aberto? Acesse http://localhost:${PORT}`);
    console.error('Para usar outra porta: defina a variável PORT (ex.: set PORT=3031).');
  } else {
    console.error(e);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const port = server.address().port;
  const local = `http://localhost:${port}`;
  console.log('\n  Demandas está rodando.\n');
  console.log(`  Neste computador:  ${local}`);
  if (HOST === '0.0.0.0') for (const ip of lanAddresses()) console.log(`  Na rede:           http://${ip}:${port}`);
  console.log(`\n  Banco de dados:    ${DB_FILE}`);
  console.log(`  Backups diários:   ${path.join(DATA_DIR, 'backups')}`);
  console.log('\n  Para parar, feche esta janela ou aperte Ctrl+C.\n');
  if (args.includes('--abrir')) openBrowser(local);
});

function shutdown() {
  dailyBackup();   // guarda o estado mais recente ao fechar
  for (const c of clients) c.res.end();
  server.close();
  try { db.close(); } catch { /* já fechado */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);   // Windows: fechar a janela do servidor
