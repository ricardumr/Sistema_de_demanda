// Regras de negócio e acesso ao banco: validação, histórico, conclusão de itens que se repetem.
import crypto from 'node:crypto';
import { isDate, isTime, cleanRule, nextOccurrence, localToday } from '../public/js/recur.js';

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

const DEFAULTS = {
  kind: 'demanda', title: '', status: 'afazer', prio: 'media', date: null, start: null, end: null,
  location: '', requester: '', assignees: [], participants: '', tags: [], notes: '', checklist: [],
  recur: null, skip: [], seriesId: null, remind: null,
};
// Campos cuja mudança aparece no histórico como "mudou X"
const TRACKED = ['title', 'kind', 'date', 'start', 'end', 'status', 'prio', 'assignees', 'location',
  'requester', 'participants', 'tags', 'recur', 'remind'];
const COALESCE_MS = 10 * 60e3;   // edições seguidas de anotações/checklist viram uma linha só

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
  return it;
}

function rowToItem(r) {
  return {
    id: r.id, kind: r.kind, title: r.title, status: r.status, prio: r.prio,
    date: r.date, start: r.start_time, end: r.end_time,
    location: r.location, requester: r.requester, assignees: parseJson(r.assignees, []),
    participants: r.participants, tags: parseJson(r.tags, []), notes: r.notes,
    checklist: parseJson(r.checklist, []), recur: parseJson(r.recur, null), skip: parseJson(r.skip, []),
    seriesId: r.series_id, remind: r.remind,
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
  };
}

const rowToNote = r => ({ id: r.id, text: r.text, date: r.date, createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at });

// Tarefa do backup antigo (versão só no navegador) → item novo
const fromOldTask = t => (t && typeof t === 'object' ? {
  id: t.id, kind: 'demanda', title: t.title, date: t.due ?? null, prio: t.prio, notes: t.notes ?? '',
  status: t.done ? 'concluida' : 'afazer', createdAt: t.created, doneAt: t.doneAt,
} : null);

export class Store {
  constructor(db) {
    this.db = db;
    this.statements = new Map();
  }

  q(sql) {
    let st = this.statements.get(sql);
    if (!st) { st = this.db.prepare(sql); this.statements.set(sql, st); }
    return st;
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // Número que sobe a cada alteração; os navegadores usam para saber que há novidade
  bumpVersion() {
    this.q(`INSERT INTO meta (key, value) VALUES ('version', '1')
            ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).run();
  }
  version() {
    const r = this.q(`SELECT value FROM meta WHERE key = 'version'`).get();
    return r ? Number(r.value) : 0;
  }

  /* ---------------- usuários ---------------- */
  userCount() { return this.q('SELECT COUNT(*) AS n FROM users').get().n; }
  users() { return this.q('SELECT id, username, name FROM users ORDER BY id').all().map(u => ({ ...u })); }
  userIds() { return new Set(this.q('SELECT id FROM users').all().map(r => r.id)); }
  userByUsername(username) { return this.q('SELECT * FROM users WHERE username = ?').get(String(username)) || null; }
  userById(id) { return this.q('SELECT * FROM users WHERE id = ?').get(id) || null; }
  publicUser(u) { return u ? { id: u.id, username: u.username, name: u.name } : null; }

  createUser({ username, name, passHash }) {
    if (this.userByUsername(username)) throw new HttpError(409, 'Já existe alguém com esse usuário.');
    const r = this.q('INSERT INTO users (username, name, pass_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(username, name, passHash, Date.now());
    return this.publicUser(this.userById(Number(r.lastInsertRowid)));
  }
  setPassword(id, passHash) { this.q('UPDATE users SET pass_hash = ? WHERE id = ?').run(passHash, id); }
  setName(id, name) { this.q('UPDATE users SET name = ? WHERE id = ?').run(name, id); }

  /* ---------------- sessões ---------------- */
  createSession(userId, tokenHash, expiresAt) {
    this.q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, Date.now(), expiresAt);
  }
  sessionByHash(tokenHash) {
    return this.q(`SELECT s.expires_at, u.id, u.username, u.name FROM sessions s
                   JOIN users u ON u.id = s.user_id
                   WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, Date.now()) || null;
  }
  renewSession(tokenHash, expiresAt) { this.q('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt, tokenHash); }
  deleteSession(tokenHash) { this.q('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash); }
  deleteUserSessions(userId, exceptHash = '') {
    this.q('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, exceptHash);
  }

  // Limpeza: sessões vencidas e itens na lixeira há mais de 30 dias
  purge() {
    const now = Date.now();
    const old = now - 30 * 864e5;
    this.q('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.q('DELETE FROM history WHERE item_id IN (SELECT id FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?)').run(old);
    this.q('DELETE FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?').run(old);
  }

  /* ---------------- histórico ---------------- */
  addHistory(itemId, userId, action, detail, coalesceMs = 0) {
    const now = Date.now();
    if (coalesceMs) {
      const last = this.q('SELECT id, user_id, action, at FROM history WHERE item_id = ? ORDER BY id DESC LIMIT 1').get(itemId);
      if (last && last.user_id === userId && last.action === action && now - last.at < coalesceMs) {
        this.q('UPDATE history SET at = ? WHERE id = ?').run(now, last.id);
        return;
      }
    }
    this.q('INSERT INTO history (item_id, user_id, at, action, detail) VALUES (?, ?, ?, ?, ?)')
      .run(itemId, userId ?? null, now, action, detail == null ? null : JSON.stringify(detail));
  }

  /* ---------------- itens (demandas e reuniões) ---------------- */
  listItems() {
    return this.q('SELECT * FROM items WHERE deleted_at IS NULL ORDER BY created_at').all().map(rowToItem);
  }

  getItem(id, { withDeleted = false } = {}) {
    const r = this.q('SELECT * FROM items WHERE id = ?').get(String(id));
    if (!r || (!withDeleted && r.deleted_at != null)) return null;
    return rowToItem(r);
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
    if (has('start')) out.start = isTime(input.start) ? input.start : null;
    if (has('end')) out.end = isTime(input.end) ? input.end : null;
    for (const k of ['location', 'requester', 'participants']) if (has(k)) out[k] = str(input[k], 500).trim();
    if (has('notes')) out.notes = str(input.notes, 200000);
    if (has('assignees')) {
      const ids = this.userIds();
      out.assignees = Array.isArray(input.assignees) ? [...new Set(input.assignees.map(Number))].filter(n => ids.has(n)) : [];
    }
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
    this.q(`UPDATE items SET kind = :kind, title = :title, status = :status, prio = :prio, date = :date,
              start_time = :start_time, end_time = :end_time, location = :location, requester = :requester,
              assignees = :assignees, participants = :participants, tags = :tags, notes = :notes,
              checklist = :checklist, recur = :recur, skip = :skip, series_id = :series_id, remind = :remind,
              updated_at = :updated_at, updated_by = :updated_by, done_at = :done_at, done_by = :done_by
            WHERE id = :id`).run({ id, ...itemToRow(it), ...meta });
  }

  createItem(data, userId, { importing = false } = {}) {
    const f = this.cleanFields(data);
    if (!f.title) throw new HttpError(400, 'Informe o título.');
    const id = isId(data.id) ? data.id : crypto.randomUUID();
    if (this.q('SELECT 1 FROM items WHERE id = ?').get(id)) throw new HttpError(409, 'Já existe um item com esse identificador.');
    const now = Date.now();
    const it = normalize({ ...structuredClone(DEFAULTS), ...f });
    const createdAt = importing && Number(data.createdAt) > 0 ? Number(data.createdAt) : now;
    let doneAt = null, doneBy = null;
    if (it.status === 'concluida') {
      doneAt = importing && Number(data.doneAt) > 0 ? Number(data.doneAt) : now;
      doneBy = userId;
    }
    this.q(`INSERT INTO items (id, kind, title, status, prio, date, start_time, end_time, location, requester,
              assignees, participants, tags, notes, checklist, recur, skip, series_id, remind,
              created_at, created_by, updated_at, updated_by, done_at, done_by)
            VALUES (:id, :kind, :title, :status, :prio, :date, :start_time, :end_time, :location, :requester,
              :assignees, :participants, :tags, :notes, :checklist, :recur, :skip, :series_id, :remind,
              :created_at, :created_by, :updated_at, :updated_by, :done_at, :done_by)`)
      .run({ id, ...itemToRow(it), created_at: createdAt, created_by: userId, updated_at: now, updated_by: userId, done_at: doneAt, done_by: doneBy });
    if (!importing) this.addHistory(id, userId, 'create', null);
    return this.getItem(id);
  }

  // Devolve { item, prev }. `prev` existe quando o item foi concluído agora: serve para o "Desfazer".
  updateItem(id, patch, userId) {
    const cur = this.getItem(id);
    if (!cur) throw new HttpError(404, 'Item não encontrado (pode ter sido excluído).');
    const f = this.cleanFields(patch);
    const next = normalize({ ...cur, ...f });
    const now = Date.now();
    let doneAt = cur.doneAt, doneBy = cur.doneBy, prev = null;

    const becameDone = next.status === 'concluida' && cur.status !== 'concluida';
    const reopened = next.status !== 'concluida' && cur.status === 'concluida';
    if (becameDone) {
      prev = { status: cur.status, date: cur.date, checklist: cur.checklist };
      const occ = next.date;
      // Demanda que se repete: concluir avança para a próxima ocorrência e zera o checklist
      if (next.recur && next.kind === 'demanda') {
        const nd = nextOccurrence(next, next.date, localToday());
        if (nd) {
          next.date = nd;
          next.status = 'afazer';
          next.checklist = next.checklist.map(c => ({ ...c, done: false }));
        }
      }
      if (next.status === 'concluida') { doneAt = now; doneBy = userId; }
      this.addHistory(id, userId, 'done', { date: occ });
    } else if (reopened) {
      doneAt = null;
      doneBy = null;
      this.addHistory(id, userId, 'reopen', null);
    }

    const changes = {};
    for (const k of TRACKED) {
      if (!(k in f) || same(cur[k], next[k])) continue;
      if ((becameDone || reopened) && k === 'status') continue;
      if (becameDone && k === 'date') continue;
      changes[k] = [cur[k], next[k]];
    }
    if (Object.keys(changes).length) this.addHistory(id, userId, 'update', changes);
    if ('notes' in f && f.notes !== cur.notes) this.addHistory(id, userId, 'notes', null, COALESCE_MS);
    if ('checklist' in f && !becameDone && !same(cur.checklist, next.checklist)) this.addHistory(id, userId, 'checklist', null, COALESCE_MS);
    for (const d of next.skip) if (!cur.skip.includes(d)) this.addHistory(id, userId, 'skip', { date: d });

    this.writeItem(id, next, { updated_at: now, updated_by: userId, done_at: doneAt, done_by: doneBy });
    return { item: this.getItem(id), prev };
  }

  // "Desfazer" logo depois de concluir: volta status/data/checklist e apaga o registro de conclusão
  undoDone(id, prev, userId) {
    const cur = this.getItem(id);
    if (!cur) throw new HttpError(404, 'Item não encontrado.');
    const p = prev && typeof prev === 'object' ? prev : {};
    const f = this.cleanFields(Object.fromEntries(['status', 'date', 'checklist'].filter(k => k in p).map(k => [k, p[k]])));
    const next = normalize({ ...cur, ...f });
    const done = next.status === 'concluida';
    this.writeItem(id, next, {
      updated_at: Date.now(), updated_by: userId,
      done_at: done ? cur.doneAt : null, done_by: done ? cur.doneBy : null,
    });
    this.q(`DELETE FROM history WHERE id = (
              SELECT id FROM history WHERE item_id = ? AND user_id = ? AND action = 'done' AND at > ?
              ORDER BY id DESC LIMIT 1)`).run(id, userId, Date.now() - 30 * 60e3);
    return this.getItem(id);
  }

  deleteItem(id, userId) {
    if (!this.getItem(id)) throw new HttpError(404, 'Item não encontrado.');
    const now = Date.now();
    this.q('UPDATE items SET deleted_at = ?, updated_at = ?, updated_by = ? WHERE id = ?').run(now, now, userId, id);
    this.addHistory(id, userId, 'delete', null);
  }

  restoreItem(id, userId) {
    if (!this.getItem(id, { withDeleted: true })) throw new HttpError(404, 'Item não encontrado.');
    this.q('UPDATE items SET deleted_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?').run(Date.now(), userId, id);
    this.addHistory(id, userId, 'restore', null);
    return this.getItem(id);
  }

  // Separa uma ocorrência de uma série (editar "só esta"): cria um item avulso e cancela a data na série
  detach(id, date, fields, userId) {
    const s = this.getItem(id);
    if (!s) throw new HttpError(404, 'Item não encontrado.');
    if (!s.recur) throw new HttpError(400, 'Este item não se repete.');
    if (!isDate(date)) throw new HttpError(400, 'Data da ocorrência inválida.');
    const base = {
      kind: s.kind, title: s.title, status: s.status, prio: s.prio, start: s.start, end: s.end,
      location: s.location, requester: s.requester, assignees: s.assignees, participants: s.participants,
      tags: s.tags, notes: s.notes, checklist: s.checklist, remind: s.remind,
    };
    const extra = fields && typeof fields === 'object' ? fields : {};
    const item = this.createItem({
      ...base, ...extra,
      date: 'date' in extra ? extra.date : date,
      recur: null, skip: [], seriesId: s.id, id: extra.id,
    }, userId);
    const { item: series } = this.updateItem(id, { skip: [...s.skip, date] }, userId);
    return { item, series };
  }

  /* ---------------- atividade: comentários + histórico ---------------- */
  activity(itemId) {
    if (!this.getItem(itemId, { withDeleted: true })) throw new HttpError(404, 'Item não encontrado.');
    const comments = this.q('SELECT id, user_id, at, text FROM comments WHERE item_id = ? ORDER BY at, id').all(itemId)
      .map(r => ({ id: r.id, userId: r.user_id, at: r.at, text: r.text }));
    const history = this.q('SELECT id, user_id, at, action, detail FROM history WHERE item_id = ? ORDER BY at, id').all(itemId)
      .map(r => ({ id: r.id, userId: r.user_id, at: r.at, action: r.action, detail: parseJson(r.detail, null) }));
    return { comments, history };
  }

  addComment(itemId, userId, text) {
    if (!this.getItem(itemId)) throw new HttpError(404, 'Item não encontrado.');
    const t = str(text, 5000).trim();
    if (!t) throw new HttpError(400, 'Escreva o comentário.');
    const at = Date.now();
    const r = this.q('INSERT INTO comments (item_id, user_id, at, text) VALUES (?, ?, ?, ?)').run(itemId, userId, at, t);
    return { id: Number(r.lastInsertRowid), userId, at, text: t };
  }

  deleteComment(id, userId) {
    const c = this.q('SELECT * FROM comments WHERE id = ?').get(Number(id));
    if (!c) throw new HttpError(404, 'Comentário não encontrado.');
    if (c.user_id !== userId) throw new HttpError(403, 'Só quem escreveu pode apagar o comentário.');
    this.q('DELETE FROM comments WHERE id = ?').run(c.id);
  }

  // Conclusões (inclusive de cada ocorrência de demandas que se repetem), para o painel
  completions(sinceMs) {
    return this.q(`SELECT item_id, user_id, at, detail FROM history WHERE action = 'done' AND at >= ? ORDER BY at`).all(sinceMs)
      .map(r => ({ itemId: r.item_id, userId: r.user_id, at: r.at, date: parseJson(r.detail, {})?.date ?? null }));
  }

  /* ---------------- anotações soltas ---------------- */
  listNotes() { return this.q('SELECT * FROM notes ORDER BY updated_at DESC').all().map(rowToNote); }
  getNote(id) { const r = this.q('SELECT * FROM notes WHERE id = ?').get(String(id)); return r ? rowToNote(r) : null; }

  createNote(data, userId, { importing = false } = {}) {
    const text = str(data?.text, 50000);
    if (!text.trim()) throw new HttpError(400, 'A anotação está vazia.');
    const id = isId(data.id) ? data.id : crypto.randomUUID();
    if (this.getNote(id)) throw new HttpError(409, 'Já existe uma anotação com esse identificador.');
    const now = Date.now();
    const created = importing ? Number(data.createdAt ?? data.created) || now : now;
    const updated = importing ? Number(data.updatedAt ?? data.updated) || now : now;
    this.q('INSERT INTO notes (id, text, date, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, text, isDate(data.date) ? data.date : null, created, userId, updated);
    return this.getNote(id);
  }

  updateNote(id, patch) {
    const cur = this.getNote(id);
    if (!cur) throw new HttpError(404, 'Anotação não encontrada.');
    const text = typeof patch?.text === 'string' ? patch.text.slice(0, 50000) : cur.text;
    const date = patch && 'date' in patch ? (isDate(patch.date) ? patch.date : null) : cur.date;
    this.q('UPDATE notes SET text = ?, date = ?, updated_at = ? WHERE id = ?').run(text, date, Date.now(), id);
    return this.getNote(id);
  }

  deleteNote(id) {
    const r = this.q('DELETE FROM notes WHERE id = ?').run(String(id));
    if (!r.changes) throw new HttpError(404, 'Anotação não encontrada.');
  }

  /* ---------------- backup em JSON ---------------- */
  exportAll() {
    return { app: 'demandas', version: 3, exportedAt: new Date().toISOString(), items: this.listItems(), notes: this.listNotes() };
  }

  // Aceita o backup novo e os da versão antiga (só navegador). Itens com o mesmo id são substituídos.
  importAll(data, userId) {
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
      const existing = isId(raw.id) ? this.getItem(raw.id, { withDeleted: true }) : null;
      if (existing) {
        const next = normalize({ ...existing, ...f });
        const done = next.status === 'concluida';
        this.writeItem(existing.id, next, {
          updated_at: Date.now(), updated_by: userId,
          done_at: done ? existing.doneAt || Number(raw.doneAt) || Date.now() : null,
          done_by: done ? existing.doneBy ?? userId : null,
        });
        this.q('UPDATE items SET deleted_at = NULL WHERE id = ?').run(existing.id);
      } else {
        this.createItem(raw, userId, { importing: true });
      }
      ni++;
    }
    for (const raw of notes) {
      if (!raw || typeof raw.text !== 'string' || !raw.text.trim()) continue;
      if (isId(raw.id) && this.getNote(raw.id)) this.updateNote(raw.id, raw);
      else this.createNote(raw, userId, { importing: true });
      nn++;
    }
    return { items: ni, notes: nn };
  }
}
