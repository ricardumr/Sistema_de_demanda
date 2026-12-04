// Ações que alteram dados: atualizam a tela na hora e confirmam com o servidor.
import { S, itemById, isMeeting, isDone } from './state.js';
import { api, setKnownVersion } from './api.js';
import { render } from './views.js';
import { toast, fmtDate, fmtShort, uid } from './util.js';

// Anotações com salvamento pendente: uma atualização vinda do servidor não pode sobrescrevê-las
export const pendingItemNotes = new Set();
export const pendingNotes = new Set();

export function upsertLocal(item) {
  const i = S.items.findIndex(x => x.id === item.id);
  if (i >= 0) S.items[i] = item;
  else S.items.push(item);
}

export function fail(e) {
  if (e?.status === 401) return;          // a tela de login já foi mostrada
  toast(e?.message || 'Algo deu errado.');
  refresh();
}

// Chamado quando chega um pedido de amizade novo (app.js liga ao diálogo de amigos)
let onNewRequest = () => {};
export const setNewRequestHandler = fn => { onNewRequest = fn; };

export function applyData(d) {
  const localItemNotes = new Map(S.items.filter(it => pendingItemNotes.has(it.id)).map(it => [it.id, it.notes]));
  const localNotes = S.notes.filter(n => n._local || pendingNotes.has(n.id));
  const firstLoad = S.version === 0 || S.me?.id !== d.me.id;
  const knownRequests = new Set(S.requests.incoming.map(u => u.id));
  S.me = d.me;
  S.users = d.users;
  S.friends = d.friends;
  S.requests = d.requests;
  const fresh = d.requests.incoming.filter(u => !knownRequests.has(u.id));
  if (!firstLoad && fresh.length) onNewRequest(fresh);
  S.items = d.items.map(it => (localItemNotes.has(it.id) ? { ...it, notes: localItemNotes.get(it.id) } : it));
  S.completions = d.completions;
  S.version = d.version;
  setKnownVersion(d.version);
  const localIds = new Set(localNotes.map(n => n.id));
  S.notes = [...localNotes, ...d.notes.filter(n => !localIds.has(n.id))];
}

export async function refresh() {
  try {
    applyData(await api('GET', '/api/data'));
    render();
    return true;
  } catch (e) {
    if (e.status !== 401) toast(e.message);
    return false;
  }
}

/* ---------------- itens ---------------- */
export async function createItem(fields) {
  try {
    const { item } = await api('POST', '/api/items', fields);
    upsertLocal(item);
    render();
    return item;
  } catch (e) {
    fail(e);
    return null;
  }
}

// Aplica na tela na hora (otimista); se o servidor recusar, desfaz e avisa
export async function patchItem(id, patch, { quiet = false } = {}) {
  const it = itemById(id);
  if (!it) return null;
  const before = structuredClone(it);
  Object.assign(it, patch);
  if (!quiet) render();
  try {
    const r = await api('PATCH', `/api/items/${encodeURIComponent(id)}`, patch);
    upsertLocal(r.item);
    if (!quiet) render();
    return r;
  } catch (e) {
    const cur = itemById(id);
    if (cur) Object.assign(cur, before);
    fail(e);
    return null;
  }
}

export function doneToast(id, r) {
  if (!r?.prev) return;
  // Conta já no painel (as conclusões desta aba não voltam pelo aviso em tempo real)
  const record = { itemId: id, userId: S.me.id, at: Date.now(), date: r.prev.date };
  S.completions.push(record);
  const next = r.item;
  const msg = next.status === 'concluida' ? 'Concluída ✓' : `Concluída ✓ · próxima: ${fmtDate(next.date)}`;
  toast(msg, async () => {
    try {
      const u = await api('POST', `/api/items/${encodeURIComponent(id)}/undo-done`, { prev: r.prev });
      upsertLocal(u.item);
      S.completions = S.completions.filter(c => c !== record);
      render();
    } catch (e) {
      fail(e);
    }
  });
}

export async function toggleDone(id) {
  const it = itemById(id);
  if (!it || isMeeting(it)) return;
  if (isDone(it)) { await patchItem(id, { status: 'afazer' }); return; }
  doneToast(id, await patchItem(id, { status: 'concluida' }));
}

export async function setStatus(id, status) {
  const it = itemById(id);
  if (!it || it.status === status) return;
  const r = await patchItem(id, { status });
  if (status === 'concluida') doneToast(id, r);
}

export async function moveItem(id, patch, label) {
  const it = itemById(id);
  if (!it) return;
  const old = Object.fromEntries(Object.keys(patch).map(k => [k, it[k]]));
  const r = await patchItem(id, patch);
  if (r) toast(label, () => patchItem(id, old));
}

export async function deleteItem(id) {
  const it = itemById(id);
  if (!it) return;
  S.items = S.items.filter(x => x.id !== id);
  render();
  try {
    await api('DELETE', `/api/items/${encodeURIComponent(id)}`);
  } catch (e) {
    fail(e);
    return;
  }
  toast(isMeeting(it) ? 'Reunião excluída' : 'Demanda excluída', async () => {
    try {
      const r = await api('POST', `/api/items/${encodeURIComponent(id)}/restore`);
      upsertLocal(r.item);
      render();
    } catch (e) {
      fail(e);
    }
  });
}

// Item que outra pessoa compartilhou comigo: deixo de ver (não apaga para os outros)
export async function leaveItem(id) {
  const it = itemById(id);
  if (!it) return;
  S.items = S.items.filter(x => x.id !== id);
  render();
  try {
    await api('POST', `/api/items/${encodeURIComponent(id)}/leave`);
    toast(`Você saiu de “${it.title}”`);
  } catch (e) {
    fail(e);
  }
}

export async function clearDone(ids) {
  if (!ids.length) return;
  S.items = S.items.filter(x => !ids.includes(x.id));
  render();
  try {
    for (const id of ids) await api('DELETE', `/api/items/${encodeURIComponent(id)}`);
  } catch (e) {
    fail(e);
    return;
  }
  toast(`${ids.length} concluída(s) removida(s)`, async () => {
    try {
      for (const id of ids) upsertLocal((await api('POST', `/api/items/${encodeURIComponent(id)}/restore`)).item);
      render();
    } catch (e) {
      fail(e);
    }
  });
}

// Reunião que se repete: cancela só uma data
export async function cancelOccurrence(id, occ) {
  const it = itemById(id);
  if (!it) return;
  const r = await patchItem(id, { skip: [...it.skip, occ] });
  if (r) {
    toast(`Reunião de ${fmtShort(occ)} cancelada`, () => {
      const cur = itemById(id);
      if (cur) patchItem(id, { skip: cur.skip.filter(d => d !== occ) });
    });
  }
}

// Reunião que se repete: altera só uma data (vira um item avulso)
export async function detachOccurrence(id, occ, fields) {
  try {
    const r = await api('POST', `/api/items/${encodeURIComponent(id)}/detach`, { date: occ, fields: { ...fields, id: uid() } });
    upsertLocal(r.series);
    upsertLocal(r.item);
    render();
    return r.item;
  } catch (e) {
    fail(e);
    return null;
  }
}

/* ---------------- anotações (salvam sozinhas enquanto se digita) ---------------- */
const itemTimers = new Map();
const noteTimers = new Map();
const noteChains = new Map();

export function queueItemNotes(id, text) {
  const it = itemById(id);
  if (!it) return;
  it.notes = text;
  pendingItemNotes.add(id);
  clearTimeout(itemTimers.get(id));
  itemTimers.set(id, setTimeout(() => flushItemNotes(id), 700));
}

async function flushItemNotes(id, keepalive = false) {
  itemTimers.delete(id);
  const it = itemById(id);
  if (!it) { pendingItemNotes.delete(id); return; }
  const text = it.notes;
  try {
    const r = await api('PATCH', `/api/items/${encodeURIComponent(id)}`, { notes: text }, { keepalive });
    const cur = itemById(id);
    if (cur) Object.assign(cur, { ...r.item, notes: cur.notes });
  } catch (e) {
    toast(`Não foi possível salvar a anotação: ${e.message}`);
  } finally {
    if (itemById(id)?.notes === text && !itemTimers.has(id)) pendingItemNotes.delete(id);
  }
}

export function createLooseNote() {
  const n = { id: uid(), text: '', date: null, createdAt: Date.now(), createdBy: S.me.id, updatedAt: Date.now(), _local: true };
  S.notes.unshift(n);
  return n;
}

export function queueNote(id, text) {
  const n = S.notes.find(x => x.id === id);
  if (!n) return;
  n.text = text;
  n.updatedAt = Date.now();
  pendingNotes.add(id);
  clearTimeout(noteTimers.get(id));
  noteTimers.set(id, setTimeout(() => flushNote(id), 700));
}

function flushNote(id, keepalive = false) {
  noteTimers.delete(id);
  const p = (noteChains.get(id) || Promise.resolve()).then(async () => {
    const n = S.notes.find(x => x.id === id);
    if (!n) return;
    const text = n.text;
    try {
      if (!text.trim()) {
        // Apagou todo o texto: some do servidor (volta a ser criada se escrever de novo)
        if (!n._local) { await api('DELETE', `/api/notes/${encodeURIComponent(id)}`, {}, { keepalive }); n._local = true; }
      } else if (n._local) {
        await api('POST', '/api/notes', { id, text, date: n.date }, { keepalive });
        n._local = false;
      } else {
        await api('PATCH', `/api/notes/${encodeURIComponent(id)}`, { text }, { keepalive });
      }
    } catch (e) {
      toast(`Não foi possível salvar a anotação: ${e.message}`);
    }
    if (S.notes.find(x => x.id === id)?.text === text && !noteTimers.has(id)) pendingNotes.delete(id);
  });
  noteChains.set(id, p);
  return p;
}

// Ao fechar a página: envia o que ainda estiver esperando
export function flushAll() {
  for (const [id, t] of itemTimers) { clearTimeout(t); flushItemNotes(id, true); }
  for (const [id, t] of noteTimers) { clearTimeout(t); flushNote(id, true); }
}

export async function deleteNote(id) {
  const idx = S.notes.findIndex(n => n.id === id);
  if (idx < 0) return;
  const [n] = S.notes.splice(idx, 1);
  clearTimeout(noteTimers.get(id));
  noteTimers.delete(id);
  pendingNotes.delete(id);
  render();
  if (n._local) return;
  try {
    await api('DELETE', `/api/notes/${encodeURIComponent(id)}`);
  } catch (e) {
    fail(e);
    return;
  }
  if (n.text.trim()) {
    toast('Anotação excluída', async () => {
      try {
        await api('POST', '/api/notes', { id: n.id, text: n.text, date: n.date });
        S.notes.splice(Math.min(idx, S.notes.length), 0, { ...n, _local: false });
        render();
      } catch (e) {
        fail(e);
      }
    });
  }
}

// Move o texto de uma anotação solta para as anotações de uma demanda/reunião
export async function linkNote(noteId, itemId) {
  const n = S.notes.find(x => x.id === noteId);
  const it = itemById(itemId);
  if (!n || !it) return;
  if (!n.text.trim()) { toast('Escreva a anotação antes de vincular.'); render(); return; }
  const prevNotes = it.notes;
  const merged = it.notes.trim() ? `${it.notes.trimEnd()}\n\n${n.text}` : n.text;
  const r = await patchItem(itemId, { notes: merged });
  if (!r) return;
  S.notes = S.notes.filter(x => x.id !== noteId);
  clearTimeout(noteTimers.get(noteId));
  noteTimers.delete(noteId);
  pendingNotes.delete(noteId);
  if (!n._local) {
    try { await api('DELETE', `/api/notes/${encodeURIComponent(noteId)}`); } catch (e) { fail(e); }
  }
  render();
  toast(`Vinculada a “${it.title}”`, async () => {
    await patchItem(itemId, { notes: prevNotes });
    try {
      await api('POST', '/api/notes', { id: n.id, text: n.text, date: n.date });
      S.notes.unshift({ ...n, _local: false });
      render();
    } catch (e) {
      fail(e);
    }
  });
}

export async function importData(data) {
  const r = await api('POST', '/api/import', data);
  await refresh();
  return r;
}
