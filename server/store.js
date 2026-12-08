// Regras de negócio e acesso ao banco: validação, histórico, conclusão de itens que se repetem,
// amigos e compartilhamento (cada pessoa só vê os itens dos quais é membro).
// Tudo é assíncrono: o banco pode ser um arquivo local ou o Turso (na Vercel).
import crypto from 'node:crypto';
import { isDate, isTime, cleanRule, nextOccurrence, localToday, addDays, diffDays } from '../public/js/recur.js';

export const KINDS = ['demanda', 'reuniao'];
export const STATUSES = ['afazer', 'andamento', 'aguardando', 'concluida'];
export const PRIOS = ['alta', 'media', 'baixa'];
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
export const isId = s => typeof s === 'string' && ID_RE.test(s);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const parseJson = (v, fallback) => { if (v == null) return fallback; try { return JSON.parse(v); } catch { return fallback; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
const idList = v => (Array.isArray(v) ? [...new Set(v.map(Number))].filter(n => Number.isInteger(n) && n > 0) : []);

const DEFAULTS = {
  kind: 'demanda', title: '', status: 'afazer', prio: 'media', date: null, start: null, end: null,
  location: '', requester: '', assignees: [], participants: '', tags: [], notes: '', checklist: [],
  recur: null, skip: [], seriesId: null, remind: null, startDate: null, remindAt: null,
};
// Campos cuja mudança aparece no histórico como "mudou X"
const TRACKED = ['title', 'kind', 'date', 'startDate', 'start', 'end', 'status', 'prio', 'assignees', 'location',
  'requester', 'participants', 'tags', 'recur', 'remind', 'remindAt'];
const COALESCE_MS = 10 * 60e3;   // edições seguidas de anotações/checklist viram uma linha só
const PURGE_EVERY_MS = 6 * 3600e3;
const NOT_FOUND = 'Item não encontrado (pode ter sido excluído ou não estar mais compartilhado com você).';

function cleanTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const t of v) {
    if (typeof t !== 'string') continue;
    const s = t.trim().replace(/^#+/, '').toLowerCase().slice(0, 40);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= 20) break;
  }
  return out;
}

function cleanChecklist(v) {
  if (!Array.isArray(v)) return [];
  return v
    .filter(c => c && typeof c.text === 'string' && c.text.trim())
    .slice(0, 100)
    .map(c => ({ id: isId(c.id) ? c.id : crypto.randomUUID(), text: c.text.trim().slice(0, 300), done: !!c.done }));
}

// Mantém o item coerente: sem data não há horário nem repetição, fim depois do início etc.
function normalize(it) {
  if (!it.date) { it.start = null; it.end = null; it.recur = null; }
  if (!it.start) it.end = null;
  if (it.start && it.end && it.end <= it.start) it.end = null;
  if (it.recur && it.recur.until && it.recur.until < it.date) {
    const { until, ...rest } = it.recur;
    it.recur = rest;
  }
  if (!it.recur) it.skip = [];
  // Data de início e lembrete diário: só demanda com prazo; o início nunca fica depois do prazo
  if (!it.date || it.kind !== 'demanda') { it.startDate = null; it.remindAt = null; }
  if (it.startDate && it.startDate > it.date) it.startDate = it.date;
  if (it.remindAt) it.remind = null;   // um tipo de lembrete por vez
  return it;
}

// members: ids de quem vê o item (inclui quem criou, que é o dono: createdBy)
function rowToItem(r, members = []) {
  return {
    id: r.id, kind: r.kind, title: r.title, status: r.status, prio: r.prio,
    date: r.date, start: r.start_time, end: r.end_time,
    location: r.location, requester: r.requester, assignees: parseJson(r.assignees, []),
    participants: r.participants, tags: parseJson(r.tags, []), notes: r.notes,
    checklist: parseJson(r.checklist, []), recur: parseJson(r.recur, null), skip: parseJson(r.skip, []),
    seriesId: r.series_id, remind: r.remind, startDate: r.start_date ?? null, remindAt: r.remind_at ?? null, members,
    createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at, updatedBy: r.updated_by,
    doneAt: r.done_at, doneBy: r.done_by,
  };
}

function itemToRow(it) {
  return {
    kind: it.kind, title: it.title, status: it.status, prio: it.prio,
    date: it.date, start_time: it.start, end_time: it.end,
    location: it.location, requester: it.requester, assignees: JSON.stringify(it.assignees),
    participants: it.participants, tags: JSON.stringify(it.tags), notes: it.notes,
    checklist: JSON.stringify(it.checklist), recur: it.recur ? JSON.stringify(it.recur) : null,
    skip: JSON.stringify(it.skip), series_id: it.seriesId ?? null, remind: it.remind ?? null,
    start_date: it.startDate ?? null, remind_at: it.remindAt ?? null,
  };
}

const rowToNote = r => ({ id: r.id, text: r.text, date: r.date, createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at });

// Tarefa do backup antigo (versão só no navegador) → item novo
const fromOldTask = t => (t && typeof t === 'object' ? {
  id: t.id, kind: 'demanda', title: t.title, date: t.due ?? null, prio: t.prio, notes: t.notes ?? '',
  status: t.done ? 'concluida' : 'afazer', createdAt: t.created, doneAt: t.doneAt,
} : null);

const pair = (a, b) => (a < b ? [a, b] : [b, a]);
const FRIEND_ID = `CASE WHEN user_a = :me THEN user_b ELSE user_a END`;

export class Store {
  constructor(db) {
    this.db = db;
  }

  // Roda fn(storeDaTransacao) numa transação: ou grava tudo, ou nada
  tx(fn) {
    return this.db.tx(t => fn(new Store(t)));
  }

  // Número que sobe a cada alteração; os navegadores perguntam por ele para saber que há novidade
  async bumpVersion() {
    const r = await this.db.get(`INSERT INTO meta (key, value) VALUES ('version', '1')
            ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`);
    return Number(r.value);
  }
  async version() {
    const r = await this.db.get(`SELECT value FROM meta WHERE key = 'version'`);
    return r ? Number(r.value) : 0;
  }

  /* ---------------- usuários ---------------- */
  async userCount() { return (await this.db.get('SELECT COUNT(*) AS n FROM users')).n; }
  users() { return this.db.all('SELECT id, username, name FROM users ORDER BY id'); }
  userByUsername(username) { return this.db.get('SELECT * FROM users WHERE username = ?', [String(username)]); }
  userById(id) { return this.db.get('SELECT * FROM users WHERE id = ?', [id]); }
  publicUser(u) { return u ? { id: u.id, username: u.username, name: u.name } : null; }
  // A própria pessoa vê também o email (os outros nunca recebem o email de ninguém)
  selfUser(u) { return u ? { ...this.publicUser(u), email: u.email ?? null, emailVerified: u.email_verified_at != null } : null; }

  // Entrar com o usuário ou com o email (só email já confirmado)
  userByLogin(login) {
    const s = String(login ?? '').trim();
    if (s.includes('@')) return this.db.get('SELECT * FROM users WHERE email = ? AND email_verified_at IS NOT NULL', [s.toLowerCase()]);
    return this.userByUsername(s);
  }
  async emailInUse(email, exceptId = 0) {
    return !!(await this.db.get('SELECT 1 AS x FROM users WHERE email = ? AND email_verified_at IS NOT NULL AND id <> ?', [email, exceptId]));
  }
  setEmail(id, email) { return this.db.run('UPDATE users SET email = ?, email_verified_at = NULL WHERE id = ?', [email, id]); }
  async confirmEmail(id, email) {
    if (await this.emailInUse(email, id)) throw new HttpError(409, 'Esse email já está confirmado em outra conta.');
    try {
      await this.db.run('UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?', [email, Date.now(), id]);
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw new HttpError(409, 'Esse email já está confirmado em outra conta.');
      throw e;
    }
  }

  // Quem aparece para esta pessoa: ela, os amigos e quem divide algum item com ela
  visibleUsers(userId) {
    return this.db.all(`
      SELECT id, username, name FROM users WHERE id = :me
         OR id IN (SELECT ${FRIEND_ID} FROM friendships
                   WHERE status = 'accepted' AND (user_a = :me OR user_b = :me))
         OR id IN (SELECT m2.user_id FROM item_members m1 JOIN item_members m2 ON m2.item_id = m1.item_id
                   WHERE m1.user_id = :me)
      ORDER BY id`, { me: userId });
  }

  async createUser({ username, name, passHash, email = null }) {
    if (await this.userByUsername(username)) throw new HttpError(409, 'Esse usuário já está em uso. Escolha outro.');
    if (email && await this.emailInUse(email)) throw new HttpError(409, 'Esse email já tem uma conta. Se for seu, use “Esqueci minha senha”.');
    const r = await this.db.run('INSERT INTO users (username, name, pass_hash, email, created_at) VALUES (?, ?, ?, ?, ?)',
      [username, name, passHash, email, Date.now()]);
    return this.selfUser(await this.userById(r.lastId));
  }
  setPassword(id, passHash) { return this.db.run('UPDATE users SET pass_hash = ? WHERE id = ?', [passHash, id]); }
  setName(id, name) { return this.db.run('UPDATE users SET name = ? WHERE id = ?', [name, id]); }

  /* ---------------- sessões ---------------- */
  createSession(userId, tokenHash, expiresAt) {
    return this.db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [tokenHash, userId, Date.now(), expiresAt]);
  }
  sessionByHash(tokenHash) {
    return this.db.get(`SELECT s.expires_at, u.id, u.username, u.name, u.email, u.email_verified_at FROM sessions s
                        JOIN users u ON u.id = s.user_id
                        WHERE s.token_hash = ? AND s.expires_at > ?`, [tokenHash, Date.now()]);
  }
  renewSession(tokenHash, expiresAt) { return this.db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [expiresAt, tokenHash]); }
  deleteSession(tokenHash) { return this.db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]); }
  deleteUserSessions(userId, exceptHash = '') {
    return this.db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [userId, exceptHash]);
  }

  /* ---------------- limite de tentativas (login e contas novas) ---------------- */
  async attempts(kind, key, windowMs) {
    const r = await this.db.get('SELECT COUNT(*) AS n, MIN(at) AS first FROM attempts WHERE kind = ? AND key = ? AND at > ?',
      [kind, key, Date.now() - windowMs]);
    return { count: r.n, first: r.first };
  }
  addAttempt(kind, key) { return this.db.run('INSERT INTO attempts (kind, key, at) VALUES (?, ?, ?)', [kind, key, Date.now()]); }
  clearAttempts(kind, key) { return this.db.run('DELETE FROM attempts WHERE kind = ? AND key = ?', [kind, key]); }

  /* ---------------- códigos enviados por email (um ativo por conta e propósito) ---------------- */
  saveCode(userId, purpose, email, codeHash, ttlMs) {
    const now = Date.now();
    return this.db.run(`INSERT INTO email_codes (user_id, purpose, email, code_hash, created_at, expires_at, tries)
              VALUES (?, ?, ?, ?, ?, ?, 0)
              ON CONFLICT(user_id, purpose) DO UPDATE SET email = excluded.email, code_hash = excluded.code_hash,
                created_at = excluded.created_at, expires_at = excluded.expires_at, tries = 0`,
    [userId, purpose, email, codeHash, now, now + ttlMs]);
  }
  getCode(userId, purpose) { return this.db.get('SELECT * FROM email_codes WHERE user_id = ? AND purpose = ?', [userId, purpose]); }
  bumpCodeTries(userId, purpose) { return this.db.run('UPDATE email_codes SET tries = tries + 1 WHERE user_id = ? AND purpose = ?', [userId, purpose]); }
  deleteCode(userId, purpose) { return this.db.run('DELETE FROM email_codes WHERE user_id = ? AND purpose = ?', [userId, purpose]); }

  /* ---------------- configurações guardadas no banco (tabela meta) ---------------- */
  async getMeta(key) { return (await this.db.get('SELECT value FROM meta WHERE key = ?', [key]))?.value ?? null; }
  // Grava só se ainda não existe (duas instâncias ao mesmo tempo: fica a primeira) e devolve o valor que ficou
  async metaOnce(key, value) {
    await this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, value]);
    return this.getMeta(key);
  }

  /* ---------------- notificações push ---------------- */
  // Um aparelho (endpoint) pertence a uma pessoa; se outra pessoa entrar nele e ativar, passa a ser dela
  async savePushSub(userId, { endpoint, p256dh, auth }, tz) {
    const now = Date.now();
    await this.db.run(`INSERT INTO push_subs (endpoint, user_id, p256dh, auth, tz, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
                tz = excluded.tz, updated_at = excluded.updated_at`,
    [endpoint, userId, p256dh, auth, tz, now, now]);
    // No máximo 20 aparelhos por pessoa: os mais antigos saem
    await this.db.run(`DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN
              (SELECT endpoint FROM push_subs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20)`, [userId, userId]);
  }
  deletePushSub(endpoint, userId = null) {
    return userId == null
      ? this.db.run('DELETE FROM push_subs WHERE endpoint = ?', [endpoint])
      : this.db.run('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?', [endpoint, userId]);
  }
  pushSubs(userId = null) {
    return userId == null
      ? this.db.all('SELECT * FROM push_subs ORDER BY user_id, updated_at DESC')
      : this.db.all('SELECT * FROM push_subs WHERE user_id = ? ORDER BY updated_at DESC', [userId]);
  }
  // Marca o aviso como enviado; false se já tinha sido (assim duas conferências ao mesmo tempo não repetem)
  async claimPushKey(userId, key) {
    const r = await this.db.run('INSERT INTO push_sent (user_id, key, at) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO NOTHING',
      [userId, key, Date.now()]);
    return r.changes === 1;
  }
  // A conferência dos lembretes roda no máximo uma vez a cada minGapMs, mesmo chamada por vários lugares
  async claimPushTick(now, minGapMs) {
    await this.db.run(`INSERT INTO meta (key, value) VALUES ('push_tick', '0') ON CONFLICT(key) DO NOTHING`);
    const r = await this.db.run(`UPDATE meta SET value = ? WHERE key = 'push_tick' AND CAST(value AS INTEGER) <= ?`,
      [String(now), now - minGapMs]);
    return r.changes === 1;
  }

  // Limpeza: sessões vencidas, tentativas antigas, códigos vencidos e itens na lixeira há mais de 30 dias.
  // Apaga também o que depende do item (não conta com ON DELETE CASCADE, que no Turso pode estar desligado).
  async purge() {
    const now = Date.now();
    const old = now - 30 * 864e5;
    const gone = 'SELECT id FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?';
    await this.db.run('DELETE FROM sessions WHERE expires_at <= ?', [now]);
    await this.db.run('DELETE FROM attempts WHERE at < ?', [now - 864e5]);
    await this.db.run('DELETE FROM email_codes WHERE expires_at < ?', [now]);
    await this.db.run('DELETE FROM push_sent WHERE at < ?', [now - 4 * 864e5]);
    for (const t of ['history', 'comments', 'item_members']) {
      await this.db.run(`DELETE FROM ${t} WHERE item_id IN (${gone})`, [old]);
    }
    await this.db.run(`DELETE FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?`, [old]);
  }

  // Na Vercel não há tarefa rodando de hora em hora: a limpeza acontece de vez em quando, numa requisição
  async maybePurge() {
    const r = await this.db.get(`SELECT value FROM meta WHERE key = 'last_purge'`);
    if (r && Date.now() - Number(r.value) < PURGE_EVERY_MS) return;
    await this.db.run(`INSERT INTO meta (key, value) VALUES ('last_purge', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [String(Date.now())]);
    await this.purge();
  }

  /* ---------------- amigos ---------------- */
  friendship(a, b) {
    const [x, y] = pair(a, b);
    return this.db.get('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?', [x, y]);
  }

  async friendIds(userId) {
    const rows = await this.db.all(`SELECT ${FRIEND_ID} AS id FROM friendships
                                    WHERE status = 'accepted' AND (user_a = :me OR user_b = :me)`, { me: userId });
    return new Set(rows.map(r => r.id));
  }

  friends(userId) {
    return this.db.all(`SELECT u.id, u.username, u.name, f.accepted_at AS since FROM friendships f
                        JOIN users u ON u.id = CASE WHEN f.user_a = :me THEN f.user_b ELSE f.user_a END
                        WHERE f.status = 'accepted' AND (f.user_a = :me OR f.user_b = :me)
                        ORDER BY u.name COLLATE NOCASE`, { me: userId });
  }

  // Pedidos pendentes: recebidos (esperando eu aceitar) e enviados (esperando a outra pessoa)
  async friendRequests(userId) {
    const rows = await this.db.all(`SELECT u.id, u.username, u.name, f.requested_by, f.created_at AS at FROM friendships f
                                    JOIN users u ON u.id = CASE WHEN f.user_a = :me THEN f.user_b ELSE f.user_a END
                                    WHERE f.status = 'pending' AND (f.user_a = :me OR f.user_b = :me)
                                    ORDER BY f.created_at`, { me: userId });
    const strip = ({ requested_by, ...r }) => r;
    return {
      incoming: rows.filter(r => r.requested_by !== userId).map(strip),
      outgoing: rows.filter(r => r.requested_by === userId).map(strip),
    };
  }

  // Pede amizade pelo nome de usuário. Se a outra pessoa já tinha pedido, vira amizade na hora.
  async requestFriend(userId, username) {
    const name = String(username || '').trim().replace(/^@/, '');
    if (!name) throw new HttpError(400, 'Informe o usuário da pessoa.');
    const other = await this.userByUsername(name);
    if (!other) throw new HttpError(404, `Ninguém com o usuário “${name}”. Confira com a pessoa como ela escreveu.`);
    if (other.id === userId) throw new HttpError(400, 'Esse é o seu próprio usuário.');
    const f = await this.friendship(userId, other.id);
    if (f?.status === 'accepted') throw new HttpError(409, `Você e ${other.name} já são amigos.`);
    if (f && f.requested_by === userId) throw new HttpError(409, `Você já pediu. Falta ${other.name} aceitar.`);
    if (f) {
      await this.acceptFriend(userId, other.id);
      return { status: 'accepted', user: this.publicUser(other) };
    }
    const [a, b] = pair(userId, other.id);
    await this.db.run(`INSERT INTO friendships (user_a, user_b, requested_by, status, created_at) VALUES (?, ?, ?, 'pending', ?)`,
      [a, b, userId, Date.now()]);
    return { status: 'pending', user: this.publicUser(other) };
  }

  async acceptFriend(userId, otherId) {
    const f = await this.friendship(userId, otherId);
    if (!f || f.status !== 'pending' || f.requested_by === userId) throw new HttpError(404, 'Pedido de amizade não encontrado.');
    await this.db.run(`UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE user_a = ? AND user_b = ?`,
      [Date.now(), f.user_a, f.user_b]);
    return this.publicUser(await this.userById(otherId));
  }

  // Desfaz a amizade, recusa um pedido recebido ou cancela um enviado.
  // Itens já compartilhados continuam compartilhados: quem criou decide se tira a pessoa.
  async removeFriend(userId, otherId) {
    const f = await this.friendship(userId, otherId);
    if (!f) throw new HttpError(404, 'Amizade não encontrada.');
    await this.db.run('DELETE FROM friendships WHERE user_a = ? AND user_b = ?', [f.user_a, f.user_b]);
  }

  /* ---------------- histórico ---------------- */
  async addHistory(itemId, userId, action, detail, coalesceMs = 0) {
    const now = Date.now();
    if (coalesceMs) {
      const last = await this.db.get('SELECT id, user_id, action, at FROM history WHERE item_id = ? ORDER BY id DESC LIMIT 1', [itemId]);
      if (last && last.user_id === userId && last.action === action && now - last.at < coalesceMs) {
        await this.db.run('UPDATE history SET at = ? WHERE id = ?', [now, last.id]);
        return;
      }
    }
    await this.db.run('INSERT INTO history (item_id, user_id, at, action, detail) VALUES (?, ?, ?, ?, ?)',
      [itemId, userId ?? null, now, action, detail == null ? null : JSON.stringify(detail)]);
  }

  /* ---------------- membros (com quem o item está compartilhado) ---------------- */
  async memberIds(itemId) {
    return (await this.db.all('SELECT user_id FROM item_members WHERE item_id = ? ORDER BY added_at, user_id', [itemId])).map(r => r.user_id);
  }
  async addMembers(itemId, ids) {
    const now = Date.now();
    for (const id of ids) await this.db.run('INSERT OR IGNORE INTO item_members (item_id, user_id, added_at) VALUES (?, ?, ?)', [itemId, id, now]);
  }
  async removeMembers(itemId, ids) {
    for (const id of ids) await this.db.run('DELETE FROM item_members WHERE item_id = ? AND user_id = ?', [itemId, id]);
  }

  /* ---------------- itens (demandas e reuniões) ---------------- */
  async listItems(userId) {
    const rows = await this.db.all(`SELECT i.* FROM items i JOIN item_members m ON m.item_id = i.id AND m.user_id = ?
                                    WHERE i.deleted_at IS NULL ORDER BY i.created_at`, [userId]);
    const members = new Map();
    for (const r of await this.db.all(`SELECT m2.item_id, m2.user_id FROM item_members m1
                                       JOIN item_members m2 ON m2.item_id = m1.item_id
                                       WHERE m1.user_id = ? ORDER BY m2.added_at, m2.user_id`, [userId])) {
      if (!members.has(r.item_id)) members.set(r.item_id, []);
      members.get(r.item_id).push(r.user_id);
    }
    return rows.map(r => rowToItem(r, members.get(r.id) || []));
  }

  async getItem(id, { withDeleted = false } = {}) {
    const r = await this.db.get('SELECT * FROM items WHERE id = ?', [String(id)]);
    if (!r || (!withDeleted && r.deleted_at != null)) return null;
    return rowToItem(r, await this.memberIds(r.id));
  }

  // O item, se esta pessoa pode vê-lo; senão, 404 (não revela que o item existe)
  async itemFor(id, userId, opts) {
    const it = await this.getItem(id, opts);
    if (!it || !it.members.includes(userId)) throw new HttpError(404, NOT_FOUND);
    return it;
  }

  // Só os campos enviados e válidos; o resto é ignorado
  cleanFields(input) {
    const out = {};
    if (!input || typeof input !== 'object') return out;
    const has = k => Object.prototype.hasOwnProperty.call(input, k);
    if (has('kind') && KINDS.includes(input.kind)) out.kind = input.kind;
    if (has('title')) { const t = str(input.title, 300).trim(); if (t) out.title = t; }
    if (has('status') && STATUSES.includes(input.status)) out.status = input.status;
    if (has('prio') && PRIOS.includes(input.prio)) out.prio = input.prio;
    if (has('date')) out.date = isDate(input.date) ? input.date : null;
    if (has('startDate')) out.startDate = isDate(input.startDate) ? input.startDate : null;
    if (has('remindAt')) out.remindAt = isTime(input.remindAt) ? input.remindAt : null;
    if (has('start')) out.start = isTime(input.start) ? input.start : null;
    if (has('end')) out.end = isTime(input.end) ? input.end : null;
    for (const k of ['location', 'requester', 'participants']) if (has(k)) out[k] = str(input[k], 500).trim();
    if (has('notes')) out.notes = str(input.notes, 200000);
    if (has('assignees')) out.assignees = idList(input.assignees);   // filtrados pelos membros depois
    if (has('tags')) out.tags = cleanTags(input.tags);
    if (has('checklist')) out.checklist = cleanChecklist(input.checklist);
    if (has('recur')) out.recur = cleanRule(input.recur);
    if (has('skip')) out.skip = Array.isArray(input.skip) ? [...new Set(input.skip.filter(isDate))].sort().slice(-1000) : [];
    if (has('seriesId')) out.seriesId = isId(input.seriesId) ? input.seriesId : null;
    if (has('remind')) {
      const n = input.remind === null || input.remind === '' ? NaN : Number(input.remind);
      out.remind = Number.isInteger(n) && n >= 0 && n <= 20160 ? n : null;
    }
    return out;
  }

  writeItem(id, it, meta) {
    return this.db.run(`UPDATE items SET kind = :kind, title = :title, status = :status, prio = :prio, date = :date,
              start_time = :start_time, end_time = :end_time, location = :location, requester = :requester,
              assignees = :assignees, participants = :participants, tags = :tags, notes = :notes,
              checklist = :checklist, recur = :recur, skip = :skip, series_id = :series_id, remind = :remind,
              start_date = :start_date, remind_at = :remind_at, updated_at = :updated_at, updated_by = :updated_by, done_at = :done_at, done_by = :done_by
            WHERE id = :id`, { id, ...itemToRow(it), ...meta });
  }

  // members (opcional, uso interno): lista pronta de membros, sem checar amizade (ex.: copiar de uma série)
  // ownerId (opcional, uso interno): dono do item, se não for quem está criando
  async createItem(data, userId, { importing = false, members = null, ownerId = userId } = {}) {
    const f = this.cleanFields(data);
    if (!f.title) throw new HttpError(400, 'Informe o título.');
    const id = isId(data.id) ? data.id : crypto.randomUUID();
    if (await this.db.get('SELECT 1 AS x FROM items WHERE id = ?', [id])) throw new HttpError(409, 'Já existe um item com esse identificador.');

    // Com quem compartilhar: só amigos de quem cria
    let memberSet;
    if (members) memberSet = new Set([ownerId, ...members]);
    else {
      const friends = await this.friendIds(userId);
      memberSet = new Set([userId, ...idList(data.members).filter(m => friends.has(m))]);
    }

    const now = Date.now();
    const it = normalize({ ...structuredClone(DEFAULTS), ...f });
    it.assignees = it.assignees.filter(a => memberSet.has(a));
    const createdAt = importing && Number(data.createdAt) > 0 ? Number(data.createdAt) : now;
    let doneAt = null, doneBy = null;
    if (it.status === 'concluida') {
      doneAt = importing && Number(data.doneAt) > 0 ? Number(data.doneAt) : now;
      doneBy = userId;
    }
    await this.db.run(`INSERT INTO items (id, kind, title, status, prio, date, start_time, end_time, location, requester,
              assignees, participants, tags, notes, checklist, recur, skip, series_id, remind, start_date, remind_at,
              created_at, created_by, updated_at, updated_by, done_at, done_by)
            VALUES (:id, :kind, :title, :status, :prio, :date, :start_time, :end_time, :location, :requester,
              :assignees, :participants, :tags, :notes, :checklist, :recur, :skip, :series_id, :remind, :start_date, :remind_at,
              :created_at, :created_by, :updated_at, :updated_by, :done_at, :done_by)`,
    { id, ...itemToRow(it), created_at: createdAt, created_by: ownerId, updated_at: now, updated_by: userId, done_at: doneAt, done_by: doneBy });
    await this.addMembers(id, [ownerId, ...[...memberSet].filter(m => m !== ownerId)]);
    if (!importing) await this.addHistory(id, userId, 'create', null);
    return this.getItem(id);
  }

  // Novo conjunto de membros pedido pelo dono: o dono sempre fica; entra quem é amigo dele
  // ou quem já estava (uma amizade desfeita não tira a pessoa sozinha)
  async resolveMembers(cur, requested) {
    const friends = await this.friendIds(cur.createdBy);
    const next = new Set([cur.createdBy]);
    for (const m of idList(requested)) if (friends.has(m) || cur.members.includes(m)) next.add(m);
    return next;
  }

  // Devolve { item, prev }. `prev` existe quando o item foi concluído agora: serve para o "Desfazer".
  async updateItem(id, patch, userId) {
    const cur = await this.itemFor(id, userId);
    const f = this.cleanFields(patch);

    // Compartilhamento: só quem criou muda
    let members = new Set(cur.members);
    if (patch && Array.isArray(patch.members)) {
      const wanted = await this.resolveMembers(cur, patch.members);
      if (!same([...wanted].sort(), [...members].sort())) {
        if (userId !== cur.createdBy) throw new HttpError(403, 'Só quem criou pode mudar com quem o item está compartilhado.');
        const added = [...wanted].filter(m => !members.has(m));
        const removed = [...members].filter(m => !wanted.has(m));
        await this.addMembers(id, added);
        await this.removeMembers(id, removed);
        await this.addHistory(id, userId, 'share', { added, removed });
        members = wanted;
      }
    }

    const next = normalize({ ...cur, ...f });
    next.assignees = next.assignees.filter(a => members.has(a));
    const now = Date.now();
    let doneAt = cur.doneAt, doneBy = cur.doneBy, prev = null;

    const becameDone = next.status === 'concluida' && cur.status !== 'concluida';
    const reopened = next.status !== 'concluida' && cur.status === 'concluida';
    if (becameDone) {
      prev = { status: cur.status, date: cur.date, startDate: cur.startDate, checklist: cur.checklist };
      const occ = next.date;
      // Demanda que se repete: concluir avança para a próxima ocorrência e zera o checklist.
      // A data de início anda junto, mantendo a mesma distância até o prazo.
      if (next.recur && next.kind === 'demanda') {
        const nd = nextOccurrence(next, next.date, localToday());
        if (nd) {
          if (next.startDate) next.startDate = addDays(nd, -diffDays(next.date, next.startDate));
          next.date = nd;
          next.status = 'afazer';
          next.checklist = next.checklist.map(c => ({ ...c, done: false }));
        }
      }
      if (next.status === 'concluida') { doneAt = now; doneBy = userId; }
      await this.addHistory(id, userId, 'done', { date: occ });
    } else if (reopened) {
      doneAt = null;
      doneBy = null;
      await this.addHistory(id, userId, 'reopen', null);
    }

    const changes = {};
    for (const k of TRACKED) {
      if (!(k in f) || same(cur[k], next[k])) continue;
      if ((becameDone || reopened) && k === 'status') continue;
      if (becameDone && (k === 'date' || k === 'startDate')) continue;
      changes[k] = [cur[k], next[k]];
    }
    if (Object.keys(changes).length) await this.addHistory(id, userId, 'update', changes);
    if ('notes' in f && f.notes !== cur.notes) await this.addHistory(id, userId, 'notes', null, COALESCE_MS);
    if ('checklist' in f && !becameDone && !same(cur.checklist, next.checklist)) await this.addHistory(id, userId, 'checklist', null, COALESCE_MS);
    for (const d of next.skip) if (!cur.skip.includes(d)) await this.addHistory(id, userId, 'skip', { date: d });

    await this.writeItem(id, next, { updated_at: now, updated_by: userId, done_at: doneAt, done_by: doneBy });
    return { item: await this.getItem(id), prev };
  }

  // "Desfazer" logo depois de concluir: volta status/data/checklist e apaga o registro de conclusão
  async undoDone(id, prev, userId) {
    const cur = await this.itemFor(id, userId);
    const p = prev && typeof prev === 'object' ? prev : {};
    const f = this.cleanFields(Object.fromEntries(['status', 'date', 'startDate', 'checklist'].filter(k => k in p).map(k => [k, p[k]])));
    const next = normalize({ ...cur, ...f });
    const done = next.status === 'concluida';
    await this.writeItem(id, next, {
      updated_at: Date.now(), updated_by: userId,
      done_at: done ? cur.doneAt : null, done_by: done ? cur.doneBy : null,
    });
    await this.db.run(`DELETE FROM history WHERE id = (
              SELECT id FROM history WHERE item_id = ? AND user_id = ? AND action = 'done' AND at > ?
              ORDER BY id DESC LIMIT 1)`, [id, userId, Date.now() - 30 * 60e3]);
    return this.getItem(id);
  }

  async deleteItem(id, userId) {
    const it = await this.itemFor(id, userId);
    if (it.createdBy !== userId) throw new HttpError(403, 'Só quem criou pode excluir. Você pode sair do item.');
    const now = Date.now();
    await this.db.run('UPDATE items SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?', [now, now, userId, id]);
    await this.addHistory(id, userId, 'delete', null);
  }

  async restoreItem(id, userId) {
    const it = await this.itemFor(id, userId, { withDeleted: true });
    if (it.createdBy !== userId) throw new HttpError(403, 'Só quem criou pode restaurar.');
    await this.db.run('UPDATE items SET deleted_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?', [Date.now(), userId, id]);
    await this.addHistory(id, userId, 'restore', null);
    return this.getItem(id);
  }

  // Quem recebeu um item compartilhado pode sair dele (deixa de ver; some dos responsáveis)
  async leaveItem(id, userId) {
    const it = await this.itemFor(id, userId);
    if (it.createdBy === userId) throw new HttpError(400, 'Você criou este item. Para tirá-lo da sua lista, exclua.');
    await this.removeMembers(id, [userId]);
    if (it.assignees.includes(userId)) {
      await this.writeItem(id, { ...it, assignees: it.assignees.filter(a => a !== userId) }, {
        updated_at: Date.now(), updated_by: userId, done_at: it.doneAt, done_by: it.doneBy,
      });
    }
    await this.addHistory(id, userId, 'leave', null);
  }

  // Separa uma ocorrência de uma série (editar "só esta"): cria um item avulso e cancela a data na série.
  // O item novo continua do mesmo dono e com as mesmas pessoas da série.
  async detach(id, date, fields, userId) {
    const s = await this.itemFor(id, userId);
    if (!s.recur) throw new HttpError(400, 'Este item não se repete.');
    if (!isDate(date)) throw new HttpError(400, 'Data da ocorrência inválida.');
    const base = {
      kind: s.kind, title: s.title, status: s.status, prio: s.prio, start: s.start, end: s.end,
      location: s.location, requester: s.requester, assignees: s.assignees, participants: s.participants,
      tags: s.tags, notes: s.notes, checklist: s.checklist, remind: s.remind,
    };
    const extra = fields && typeof fields === 'object' ? fields : {};
    const item = await this.createItem({
      ...base, ...extra,
      date: 'date' in extra ? extra.date : date,
      recur: null, skip: [], seriesId: s.id, id: extra.id,
    }, userId, { members: s.members, ownerId: s.createdBy ?? userId });
    const { item: series } = await this.updateItem(id, { skip: [...s.skip, date] }, userId);
    return { item, series };
  }

  /* ---------------- atividade: comentários + histórico ---------------- */
  async activity(itemId, userId) {
    await this.itemFor(itemId, userId, { withDeleted: true });
    const comments = (await this.db.all('SELECT id, user_id, at, text FROM comments WHERE item_id = ? ORDER BY at, id', [itemId]))
      .map(r => ({ id: r.id, userId: r.user_id, at: r.at, text: r.text }));
    const history = (await this.db.all('SELECT id, user_id, at, action, detail FROM history WHERE item_id = ? ORDER BY at, id', [itemId]))
      .map(r => ({ id: r.id, userId: r.user_id, at: r.at, action: r.action, detail: parseJson(r.detail, null) }));
    return { comments, history };
  }

  async addComment(itemId, userId, text) {
    await this.itemFor(itemId, userId);
    const t = str(text, 5000).trim();
    if (!t) throw new HttpError(400, 'Escreva o comentário.');
    const at = Date.now();
    const r = await this.db.run('INSERT INTO comments (item_id, user_id, at, text) VALUES (?, ?, ?, ?)', [itemId, userId, at, t]);
    return { id: r.lastId, userId, at, text: t };
  }

  async deleteComment(id, userId) {
    const c = await this.db.get('SELECT * FROM comments WHERE id = ?', [Number(id) || 0]);
    if (!c) throw new HttpError(404, 'Comentário não encontrado.');
    if (c.user_id !== userId) throw new HttpError(403, 'Só quem escreveu pode apagar o comentário.');
    await this.db.run('DELETE FROM comments WHERE id = ?', [c.id]);
  }

  // Conclusões (inclusive de cada ocorrência de demandas que se repetem) dos itens que esta pessoa vê, para o painel
  async completions(userId, sinceMs) {
    return (await this.db.all(`SELECT h.item_id, h.user_id, h.at, h.detail FROM history h
                               JOIN item_members m ON m.item_id = h.item_id AND m.user_id = ?
                               WHERE h.action = 'done' AND h.at >= ? ORDER BY h.at`, [userId, sinceMs]))
      .map(r => ({ itemId: r.item_id, userId: r.user_id, at: r.at, date: parseJson(r.detail, {})?.date ?? null }));
  }

  /* ---------------- anotações soltas (de cada pessoa, não são compartilhadas) ---------------- */
  async listNotes(userId) {
    return (await this.db.all('SELECT * FROM notes WHERE created_by = ? ORDER BY updated_at DESC', [userId])).map(rowToNote);
  }
  async getNote(id) { const r = await this.db.get('SELECT * FROM notes WHERE id = ?', [String(id)]); return r ? rowToNote(r) : null; }
  async noteFor(id, userId) {
    const n = await this.getNote(id);
    if (!n || n.createdBy !== userId) throw new HttpError(404, 'Anotação não encontrada.');
    return n;
  }

  async createNote(data, userId, { importing = false } = {}) {
    const text = str(data?.text, 50000);
    if (!text.trim()) throw new HttpError(400, 'A anotação está vazia.');
    const id = isId(data.id) ? data.id : crypto.randomUUID();
    if (await this.getNote(id)) throw new HttpError(409, 'Já existe uma anotação com esse identificador.');
    const now = Date.now();
    const created = importing ? Number(data.createdAt ?? data.created) || now : now;
    const updated = importing ? Number(data.updatedAt ?? data.updated) || now : now;
    await this.db.run('INSERT INTO notes (id, text, date, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, text, isDate(data.date) ? data.date : null, created, userId, updated]);
    return this.getNote(id);
  }

  async updateNote(id, patch, userId) {
    const cur = await this.noteFor(id, userId);
    const text = typeof patch?.text === 'string' ? patch.text.slice(0, 50000) : cur.text;
    const date = patch && 'date' in patch ? (isDate(patch.date) ? patch.date : null) : cur.date;
    await this.db.run('UPDATE notes SET text = ?, date = ?, updated_at = ? WHERE id = ?', [text, date, Date.now(), id]);
    return this.getNote(id);
  }

  async deleteNote(id, userId) {
    await this.noteFor(id, userId);
    await this.db.run('DELETE FROM notes WHERE id = ?', [String(id)]);
  }

  /* ---------------- backup em JSON ---------------- */
  async exportAll(userId) {
    return {
      app: 'demandas', version: 3, exportedAt: new Date().toISOString(),
      items: await this.listItems(userId), notes: await this.listNotes(userId),
    };
  }

  // Aceita o backup novo e os da versão antiga (só navegador). Itens com o mesmo id que esta pessoa
  // vê são substituídos; os de outra pessoa nunca são tocados (o importado entra como item novo).
  async importAll(data, userId) {
    let items = [], notes = [];
    if (Array.isArray(data)) items = data.map(fromOldTask);
    else if (data && typeof data === 'object') {
      if (Array.isArray(data.items)) items = data.items;
      else if (Array.isArray(data.tasks)) items = data.tasks.map(fromOldTask);
      if (Array.isArray(data.notes)) notes = data.notes;
      else if (typeof data.notes === 'string' && data.notes.trim()) notes = [{ text: data.notes }];
    } else throw new HttpError(400, 'Arquivo de backup inválido.');

    let ni = 0, nn = 0;
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const f = this.cleanFields(raw);
      if (!f.title) continue;
      const existing = isId(raw.id) ? await this.getItem(raw.id, { withDeleted: true }) : null;
      if (existing && existing.members.includes(userId)) {
        const next = normalize({ ...existing, ...f });
        next.assignees = next.assignees.filter(a => existing.members.includes(a));
        const done = next.status === 'concluida';
        await this.writeItem(existing.id, next, {
          updated_at: Date.now(), updated_by: userId,
          done_at: done ? existing.doneAt || Number(raw.doneAt) || Date.now() : null,
          done_by: done ? existing.doneBy ?? userId : null,
        });
        await this.db.run('UPDATE items SET deleted_at = NULL WHERE id = ?', [existing.id]);
      } else {
        await this.createItem({ ...raw, id: existing ? undefined : raw.id }, userId, { importing: true });
      }
      ni++;
    }
    for (const raw of notes) {
      if (!raw || typeof raw.text !== 'string' || !raw.text.trim()) continue;
      const existing = isId(raw.id) ? await this.getNote(raw.id) : null;
      if (existing && existing.createdBy === userId) await this.updateNote(raw.id, raw, userId);
      else await this.createNote({ ...raw, id: existing ? undefined : raw.id }, userId, { importing: true });
      nn++;
    }
    return { items: ni, notes: nn };
  }
}
