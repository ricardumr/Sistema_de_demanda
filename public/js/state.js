// Estado da aplicação e consultas sobre ele (filtros, ocorrências, conflitos).
import { occurrences, nextOccurrence, addDays, toMin } from './recur.js';
import { norm, todayS, PRIO_W } from './util.js';
import { effPrio } from './urgency.js';

const savedView = localStorage.getItem('demandas.view');
const savedMode = localStorage.getItem('demandas.calmode');
const t0 = todayS();

export const S = {
  me: null,
  mail: false,          // o servidor envia emails (então a troca de email passa por código)
  users: [],
  friends: [],
  requests: { incoming: [], outgoing: [] },
  items: [],
  notes: [],
  completions: [],
  version: 0,
  ui: {
    view: ['lista', 'agenda', 'quadro', 'notas', 'painel'].includes(savedView) ? savedView : 'lista',
    calMode: ['mes', 'semana', 'dia'].includes(savedMode) ? savedMode : 'mes',
    calMonth: t0.slice(0, 8) + '01',
    selDay: t0,
    showDone: false,
    showDoneNotes: false,
    noteSearch: '',
    notesOnlyWith: false,
    qPrio: 'media',
    qKind: 'demanda',
    dashPerson: '',
  },
  filters: { q: '', prio: 'todas', people: '', tag: '', kind: '' },
};

export const itemById = id => S.items.find(i => i.id === id);
export const userById = id => S.users.find(u => u.id === id);
export const isDone = it => it.status === 'concluida';
export const isMeeting = it => it.kind === 'reuniao';
// Prioridade que vale hoje: com lembrete diário, sobe sozinha conforme o prazo chega (não é gravada)
export const prioOf = it => effPrio(it, todayS());

/* ---------------- amigos e compartilhamento ---------------- */
export const isFriend = id => S.friends.some(f => f.id === id);
export const isOwner = it => !it.createdBy || it.createdBy === S.me?.id;
export const isShared = it => (it.members?.length || 0) > 1;
// Quem dá para citar com @ na entrada rápida: eu e meus amigos
export const quickPeople = () => S.users.filter(u => u.id === S.me?.id || isFriend(u.id));
const firstName = id => userById(id)?.name.split(/\s+/)[0] || 'alguém';
const joinNames = ids => {
  const n = ids.map(firstName);
  return n.length > 1 ? `${n.slice(0, -1).join(', ')} e ${n[n.length - 1]}` : n[0] || '';
};
// "Compartilhada com Bruno" (sou o dono) ou "Compartilhada por Ana" (recebi)
export function sharedLabel(it) {
  if (!isShared(it)) return '';
  if (!isOwner(it)) {
    const others = it.members.filter(id => id !== S.me?.id && id !== it.createdBy);
    return `Compartilhada por ${firstName(it.createdBy)}${others.length ? `, com você e ${joinNames(others)}` : ''}`;
  }
  return `Compartilhada com ${joinNames(it.members.filter(id => id !== S.me?.id))}`;
}

export function userColor(id) {
  const i = S.users.findIndex(u => u.id === id);
  return i < 0 ? 0 : i % 6;
}

export function allTags() {
  const set = new Set();
  for (const it of S.items) for (const t of it.tags) set.add(t);
  return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function matchesSearch(it, q) {
  if (!q) return true;
  return norm([it.title, it.notes, it.requester, it.participants, it.location, it.tags.join(' ')].join(' ')).includes(q);
}

export function passesFilter(it) {
  const f = S.filters;
  if (f.kind && it.kind !== f.kind) return false;
  if (f.prio !== 'todas' && (isMeeting(it) || prioOf(it) !== f.prio)) return false;
  if (f.people === 'none') { if (it.assignees.length) return false; }
  else if (f.people === 'shared') { if (!isShared(it)) return false; }
  else if (f.people === 'private') { if (isShared(it)) return false; }
  else if (f.people && !it.assignees.includes(Number(f.people))) return false;
  if (f.tag && !it.tags.includes(f.tag)) return false;
  return matchesSearch(it, norm(f.q.trim()));
}

// Duração em minutos para desenhar na agenda (sem fim: reunião 1h, demanda 30 min)
export function durationOf(it) {
  if (!it.start) return 0;
  const s = toMin(it.start);
  const e = it.end ? toMin(it.end) : s + (isMeeting(it) ? 60 : 30);
  return Math.max(15, e - s);
}

// Ocorrências visíveis num intervalo: [{ it, date, ghost }]
// ghost = ocorrência futura prevista de uma demanda que se repete (ainda não é a atual)
export function entriesInRange(from, to, { filter = true } = {}) {
  const out = [];
  for (const it of S.items) {
    if (filter && !passesFilter(it)) continue;
    for (const date of occurrences(it, from, to)) {
      out.push({ it, date, ghost: !isMeeting(it) && !!it.recur && date !== it.date });
    }
  }
  return out;
}

// Entradas da Lista: demandas pela data atual; reuniões pela próxima ocorrência a partir de hoje
export function listEntries() {
  const t = todayS();
  const out = [];
  for (const it of S.items) {
    if (!passesFilter(it)) continue;
    if (isMeeting(it)) {
      if (!it.date) { out.push({ it, date: null }); continue; }
      const occ = it.recur ? nextOccurrence(it, addDays(t, -1), t) : (it.date >= t ? it.date : null);
      if (occ) out.push({ it, date: occ });
    } else {
      out.push({ it, date: it.date });
    }
  }
  return out;
}

const timeKey = e => (e.it.start ? toMin(e.it.start) : 24 * 60);
export const byWhen = (a, b) =>
  (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99') ||
  timeKey(a) - timeKey(b) ||
  PRIO_W[prioOf(a.it)] - PRIO_W[prioOf(b.it)] ||
  a.it.createdAt - b.it.createdAt;

// Itens com horário que se sobrepõem a um horário candidato, para as mesmas pessoas
export function conflictsFor(cand, date, excludeIds = []) {
  if (!date || !cand.start) return [];
  const s = toMin(cand.start);
  const e = s + durationOf(cand);
  const out = [];
  for (const it of S.items) {
    if (excludeIds.includes(it.id) || !it.start) continue;
    if (!isMeeting(it) && isDone(it)) continue;
    const samePeople = !cand.assignees.length || !it.assignees.length || cand.assignees.some(p => it.assignees.includes(p));
    if (!samePeople) continue;
    if (!occurrences(it, date, date).length) continue;
    const s2 = toMin(it.start), e2 = s2 + durationOf(it);
    if (s < e2 && s2 < e) out.push(it);
  }
  return out;
}
