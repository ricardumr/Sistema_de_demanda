// Servidor local do sistema de demandas (para rodar num computador da equipe).
// Na Vercel quem atende a API é api/index.js; este arquivo não é usado lá.
//   node server.js                 inicia (porta 3030; use PORT=xxxx para mudar)
//   node server.js --abrir         inicia e abre o navegador
//   node server.js usuarios        lista os usuários
//   node server.js senha <usuario> gera uma senha temporária para quem esqueceu
//   node server.js email <usuario> <email>   define e confirma o email (se o código não chegar)
// Com TURSO_DATABASE_URL definido, usa o banco Turso (o mesmo da Vercel) em vez do arquivo local.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { handleApi, getStore, DATA_DIR, SECURITY_HEADERS } from './server/app.js';
import * as auth from './server/auth.js';
import { mailMode } from './server/mail.js';
import { runTick } from './server/push.js';
import { localToday } from './public/js/recur.js';

const ROOT = import.meta.dirname;
const PUBLIC = path.join(ROOT, 'public');
const DB_FILE = path.join(DATA_DIR, 'demandas.db');
const PORT = process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : 3030;
const HOST = process.env.HOST || '0.0.0.0';
const KEEP_BACKUPS = 14;
const LOCAL_FILE = !process.env.TURSO_DATABASE_URL && !process.env.LIBSQL_URL;

let store;
try {
  store = await getStore();
} catch (e) {
  console.error('Não foi possível abrir o banco de dados:', e.message);
  process.exit(1);
}

/* =========================================================
 *  Comandos de terminal
 * ======================================================= */
const args = process.argv.slice(2);
const [cmd, arg, arg2] = args.filter(a => !a.startsWith('--'));

if (cmd === 'usuarios') {
  const list = await store.users();
  if (!list.length) console.log('Nenhum usuário ainda. Abra o sistema no navegador para criar o primeiro.');
  for (const u of list) {
    const row = await store.userById(u.id);
    const email = row.email ? `${row.email}${row.email_verified_at ? '' : ' (não confirmado)'}` : '(sem email)';
    console.log(`  ${u.username.padEnd(20)} ${u.name.padEnd(24)} ${email}`);
  }
  process.exit(0);
}
if (cmd === 'email') {
  const u = arg && await store.userByUsername(arg);
  const email = auth.normEmail(arg2);
  if (!u || !auth.validEmail(email)) {
    console.error(u ? `Email inválido: "${arg2 || ''}"` : `Usuário "${arg || ''}" não encontrado. Veja a lista com: node server.js usuarios`);
    console.error('Uso: node server.js email <usuario> <email>');
    process.exit(1);
  }
  try {
    await store.confirmEmail(u.id, email);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  console.log(`Email de ${u.name} (${u.username}) definido e confirmado: ${email}`);
  process.exit(0);
}
if (cmd === 'senha') {
  const u = arg && await store.userByUsername(arg);
  if (!u) {
    console.error(`Usuário "${arg || ''}" não encontrado. Veja a lista com: node server.js usuarios`);
    process.exit(1);
  }
  const pw = auth.tempPassword();
  await store.setPassword(u.id, auth.hashPassword(pw));
  await store.deleteUserSessions(u.id);
  console.log(`Nova senha de ${u.name} (${u.username}): ${pw}`);
  console.log('Entre com ela e troque em Menu › Minha conta.');
  process.exit(0);
}
if (cmd) {
  console.error(`Comando desconhecido: ${cmd}. Use "usuarios", "senha <usuario>" ou "email <usuario> <email>".`);
  process.exit(1);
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
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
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

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); res.end(); return; }
  if (url.pathname.startsWith('/api/')) handleApi(req, res);
  else serveStatic(req, res, url);
});

/* =========================================================
 *  Backup automático do banco local (data/backups): um arquivo por dia,
 *  regravado a cada hora; guarda os últimos 14 dias. No Turso, o próprio
 *  serviço guarda o histórico (restauração por data no painel do Turso).
 * ======================================================= */
let lastBackupVersion = -1;
async function dailyBackup() {
  if (!LOCAL_FILE) return;
  try {
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `demandas-${localToday()}.db`);
    const version = await store.version();
    if (version !== lastBackupVersion || !fs.existsSync(file)) {
      const tmp = `${file}.tmp`;
      fs.rmSync(tmp, { force: true });
      await store.db.run(`VACUUM INTO '${tmp.replace(/\\/g, '/').replace(/'/g, "''")}'`);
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

await store.purge();
await dailyBackup();
setInterval(async () => { await dailyBackup(); await store.purge().catch(() => {}); }, 3600e3).unref();

// Lembretes por notificação push: confere no começo de cada minuto e envia os que chegaram na hora
function schedulePush() {
  setTimeout(async () => {
    await runTick(store).catch(e => console.error(new Date().toISOString(), 'falha ao conferir lembretes push:', e.message));
    schedulePush();
  }, 60e3 - (Date.now() % 60e3) + 1000).unref();
}
schedulePush();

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
  if (LOCAL_FILE) {
    console.log(`\n  Banco de dados:    ${DB_FILE}`);
    console.log(`  Backups diários:   ${path.join(DATA_DIR, 'backups')}`);
  } else {
    console.log('\n  Banco de dados:    Turso (TURSO_DATABASE_URL)');
  }
  const mode = mailMode();
  console.log(mode === 'smtp' ? `  Envio de email:    ${process.env.SMTP_HOST} (confirmação de email obrigatória)`
    : mode === 'console' ? '  Envio de email:    só no terminal (MAIL_TRANSPORT=console)'
      : '  Envio de email:    não configurado (sem confirmação de email; veja o README)');
  console.log('\n  Para parar, feche esta janela ou aperte Ctrl+C.\n');
  if (args.includes('--abrir')) openBrowser(local);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await dailyBackup();   // guarda o estado mais recente ao fechar
  server.close();
  try { store.db.close(); } catch { /* já fechado */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);   // Windows: fechar a janela do servidor
