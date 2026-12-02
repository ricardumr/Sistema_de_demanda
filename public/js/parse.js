// Entrada rápida: lê data, horário, prioridade, #etiquetas e @pessoas do próprio texto.
// Exemplos: "Enviar relatório sexta !alta"
//           "Reunião com fornecedor amanhã 14h-15h #compras @ana"
//           "Pagar boleto dia 10"   "Call 15/12 às 9h30"
import { addDays, diffDays, weekday, isDate, pad } from './recur.js';
import { norm, todayS } from './util.js';

const WEEKDAYS = new Map([
  ['domingo', 0], ['segunda', 1], ['terca', 2], ['quarta', 3], ['quinta', 4], ['sexta', 5], ['sabado', 6],
  ['dom', 0], ['seg', 1], ['ter', 2], ['qua', 3], ['qui', 4], ['sex', 5], ['sab', 6],
]);
const PRIO_TOKENS = new Map([
  ['alta', 'alta'], ['a', 'alta'], ['1', 'alta'], ['urgente', 'alta'],
  ['media', 'media'], ['m', 'media'], ['2', 'media'],
  ['baixa', 'baixa'], ['b', 'baixa'], ['3', 'baixa'],
]);
const DATE_CONNECTORS = new Set(['ate', 'para', 'pra', 'dia', 'na', 'no', 'em']);
const TIME_CONNECTORS = new Set(['as', 'das']);
const RANGE_WORDS = new Set(['as', 'ate', 'a']);
const MEETING_WORDS = new Set(['reuniao', 'call', 'meeting', 'videochamada', 'alinhamento']);

export function prioToken(word) {
  const m = norm(word).match(/^!(\w+)$/);
  return m ? PRIO_TOKENS.get(m[1]) || null : null;
}

// "14h", "14hs", "14:30", "14h30", "9h" → 'HH:MM'. Um número sozinho não é horário.
export function timeOf(word) {
  const m = norm(word).match(/^(\d{1,2})(?:h|hs|:)(\d{2})?(?:h|hs|min)?$/);
  if (!m) return null;
  const h = +m[1], mi = m[2] ? +m[2] : 0;
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

// "14h-15h", "14-16h", "9:00-10:30"
function rangeOf(word) {
  const parts = word.split(/[-–]/);
  if (parts.length !== 2) return null;
  const end = timeOf(parts[1]);
  const start = timeOf(parts[0]) || (/^\d{1,2}$/.test(parts[0]) ? timeOf(parts[0] + 'h') : null);
  return start && end && end > start ? { start, end } : null;
}

function timeFromWords(words, end) {
  const w = words[end - 1];
  const r = rangeOf(w);
  if (r) return { ...r, n: 1 };
  const t = timeOf(w);
  if (!t) return null;
  // "14h às 15h", "14h até 15h"
  if (end >= 3 && RANGE_WORDS.has(norm(words[end - 2]))) {
    const t0 = timeOf(words[end - 3]);
    if (t0 && t0 < t) return { start: t0, end: t, n: 3 };
  }
  return { start: t, end: null, n: 1 };
}

// Lê só as palavras do FINAL do texto, para não confundir "segunda via do boleto".
function dateFromWords(words, end) {
  const t0 = todayS();
  const w = norm(words[end - 1]);
  const prev = end >= 2 ? norm(words[end - 2]) : '';

  if (w === 'hoje') return { date: t0, n: 1 };
  if (w === 'ontem') return { date: addDays(t0, -1), n: 1 };
  if (w === 'amanha') {
    if (end >= 3 && prev === 'de' && norm(words[end - 3]) === 'depois') return { date: addDays(t0, 2), n: 3 };
    return { date: addDays(t0, 1), n: 1 };
  }
  const wdKey = w.replace(/-feira$/, '');
  if (WEEKDAYS.has(wdKey)) {
    let delta = (WEEKDAYS.get(wdKey) - weekday(t0) + 7) % 7;
    const next = prev === 'proxima' || prev === 'proximo';
    if (next && delta === 0) delta = 7;
    return { date: addDays(t0, delta), n: next ? 2 : 1 };
  }
  let m = w.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (m) {
    const day = +m[1], mon = +m[2];
    let yr = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +t0.slice(0, 4);
    let s = `${yr}-${pad(mon)}-${pad(day)}`;
    if (!isDate(s)) return null;
    if (!m[3] && diffDays(s, t0) < -60) {
      yr += 1;
      s = `${yr}-${pad(mon)}-${pad(day)}`;
      if (!isDate(s)) return null;
    }
    return { date: s, n: 1 };
  }
  m = w.match(/^(\d{1,2})$/);
  if (m && prev === 'dia') {
    const day = +m[1];
    if (day < 1 || day > 31) return null;
    const [y, mo] = t0.split('-').map(Number);
    let s = `${y}-${pad(mo)}-${pad(day)}`;
    if (!isDate(s) || s < t0) {
      const ny = mo === 12 ? y + 1 : y, nm = mo === 12 ? 1 : mo + 1;
      s = `${ny}-${pad(nm)}-${pad(day)}`;
      if (!isDate(s)) return null;
    }
    return { date: s, n: 1 };
  }
  return null;
}

export function parseQuick(raw, { users = [] } = {}) {
  let words = raw.trim().split(/\s+/).filter(Boolean);
  const tags = [], people = [];

  // #etiquetas e @pessoas podem estar em qualquer lugar
  words = words.filter(w => {
    const t = w.match(/^#([\p{L}\p{N}_-]+)$/u);
    if (t && !/^\d+$/.test(t[1])) {
      const tag = t[1].toLowerCase();
      if (!tags.includes(tag)) tags.push(tag);
      return false;
    }
    const p = w.match(/^@([\p{L}\p{N}._-]+)$/u);
    if (p) {
      const key = norm(p[1]);
      const u = users.find(u => norm(u.username) === key || norm(String(u.name).split(/\s+/)[0]) === key);
      if (u) {
        if (!people.includes(u.id)) people.push(u.id);
        return false;
      }
    }
    return true;
  });

  let date = null, start = null, end = null, prio = null, n = words.length;
  let progressed = true;
  while (n > 0 && progressed) {
    progressed = false;
    if (!prio) {
      const p = prioToken(words[n - 1]);
      if (p) { prio = p; n--; progressed = true; continue; }
    }
    if (!start) {
      const r = timeFromWords(words, n);
      if (r) {
        start = r.start; end = r.end; n -= r.n;
        while (n > 1 && TIME_CONNECTORS.has(norm(words[n - 1]))) n--;
        progressed = true;
        continue;
      }
    }
    if (!date) {
      const r = dateFromWords(words, n);
      if (r) {
        date = r.date; n -= r.n;
        while (n > 1 && DATE_CONNECTORS.has(norm(words[n - 1]))) n--;
        progressed = true;
      }
    }
  }

  const kept = words.slice(0, n);
  if (!prio) {
    const i = kept.findIndex(w => prioToken(w));
    if (i >= 0) { prio = prioToken(kept[i]); kept.splice(i, 1); }
  }
  const title = kept.join(' ').trim() || raw.trim();
  const kind = MEETING_WORDS.has(norm(kept[0] || '')) ? 'reuniao' : null;
  return { title, date, start, end, prio, tags, people, kind };
}
