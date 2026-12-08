// Datas, repetição e exportação .ics.
// Funções puras, usadas tanto no navegador quanto no servidor (server/store.js).
// Datas circulam como texto 'AAAA-MM-DD' e horários como 'HH:MM'.

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const FREQS = ['daily', 'weekly', 'monthly', 'yearly'];

const DAY_MS = 86400000;
const mod = (a, n) => ((a % n) + n) % n;
export const pad = n => String(n).padStart(2, '0');

// Dias desde 1970-01-01, sem fuso horário (evita erros de horário de verão)
export function toDays(s) {
  const [y, m, d] = s.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}
export function fromDays(n) {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export const addDays = (s, n) => fromDays(toDays(s) + n);
export const diffDays = (a, b) => toDays(a) - toDays(b);
export const weekday = s => mod(toDays(s) + 4, 7);          // 0 = domingo
export const isDate = s => typeof s === 'string' && DATE_RE.test(s) && fromDays(toDays(s)) === s;
export const isTime = s => typeof s === 'string' && TIME_RE.test(s);
export const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const fromMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const ymd = s => s.split('-').map(Number);
const monthDays = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function localToday(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/* ---------------------------------------------------------
 *  Regra de repetição
 *  { freq: 'daily'|'weekly'|'monthly'|'yearly', interval: 1..99,
 *    days?: [0..6]          (semanal: dias da semana; sem isso, o dia da data inicial)
 *    monthBy?: 'nth'|'last' (mensal: "2ª terça" / "última sexta"; sem isso, o mesmo dia do mês)
 *    until?: 'AAAA-MM-DD' }
 * ------------------------------------------------------- */
export function cleanRule(r) {
  if (!r || typeof r !== 'object' || !FREQS.includes(r.freq)) return null;
  const iv = Number(r.interval);
  const out = { freq: r.freq, interval: Number.isInteger(iv) && iv >= 1 && iv <= 99 ? iv : 1 };
  if (r.freq === 'weekly' && Array.isArray(r.days)) {
    const days = [...new Set(r.days.map(Number))]
      .filter(d => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b);
    if (days.length) out.days = days;
  }
  if (r.freq === 'monthly' && (r.monthBy === 'nth' || r.monthBy === 'last')) out.monthBy = r.monthBy;
  if (isDate(r.until)) out.until = r.until;
  return out;
}

// A data d segue a regra que começa em start?
export function matches(rule, start, d) {
  const a = toDays(start), b = toDays(d);
  if (b < a) return false;
  const iv = rule.interval || 1;
  switch (rule.freq) {
    case 'daily':
      return (b - a) % iv === 0;
    case 'weekly': {
      const wa = mod(a + 4, 7), wb = mod(b + 4, 7);
      const days = rule.days && rule.days.length ? rule.days : [wa];
      if (!days.includes(wb)) return false;
      return (((b - wb) - (a - wa)) / 7) % iv === 0;
    }
    case 'monthly': {
      const [y0, m0, d0] = ymd(start), [y, m, dd] = ymd(d);
      if (((y - y0) * 12 + (m - m0)) % iv !== 0) return false;
      if (rule.monthBy === 'nth' || rule.monthBy === 'last') {
        if (mod(b + 4, 7) !== mod(a + 4, 7)) return false;
        if (rule.monthBy === 'last') return dd + 7 > monthDays(y, m);
        return Math.ceil(dd / 7) === Math.ceil(d0 / 7);
      }
      return dd === d0;
    }
    case 'yearly': {
      const [y0, m0, d0] = ymd(start), [y, m, dd] = ymd(d);
      return (y - y0) % iv === 0 && m === m0 && dd === d0;
    }
  }
  return false;
}

// Ocorrências do item entre from e to (inclusive). A data inicial sempre conta como
// a primeira ocorrência, mesmo que não caia na regra (como no padrão iCalendar).
export function occurrences(item, from, to) {
  if (!item.date) return [];
  if (!item.recur) return item.date >= from && item.date <= to ? [item.date] : [];
  const skip = item.skip || [];
  const start = toDays(item.date);
  let a = Math.max(toDays(from), start);
  let b = toDays(to);
  if (item.recur.until) b = Math.min(b, toDays(item.recur.until));
  if (b - a > 1000) b = a + 1000;
  const out = [];
  for (let n = a; n <= b; n++) {
    const s = fromDays(n);
    if ((n === start || matches(item.recur, item.date, s)) && !skip.includes(s)) out.push(s);
  }
  return out;
}

// Primeira ocorrência depois de `after` e não antes de `min` (ou null se a série acabou)
export function nextOccurrence(item, after, min = null) {
  if (!item.recur || !item.date) return null;
  const skip = item.skip || [];
  let n = Math.max(toDays(after) + 1, toDays(item.date), min ? toDays(min) : -Infinity);
  const last = Math.min(item.recur.until ? toDays(item.recur.until) : Infinity, n + 3700);
  for (; n <= last; n++) {
    const s = fromDays(n);
    if (matches(item.recur, item.date, s) && !skip.includes(s)) return s;
  }
  return null;
}

const WD_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const WD_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const masc = wd => wd === 0 || wd === 6;   // "o domingo", "o sábado"

export function describeRule(rule, start) {
  if (!rule || !start) return '';
  const iv = rule.interval || 1;
  let s;
  switch (rule.freq) {
    case 'daily':
      s = iv === 1 ? 'Todo dia' : `A cada ${iv} dias`;
      break;
    case 'weekly': {
      const days = rule.days && rule.days.length ? rule.days : [weekday(start)];
      if (iv === 1 && days.join() === '1,2,3,4,5') { s = 'Todo dia útil (seg a sex)'; break; }
      const list = days.map(d => WD_SHORT[d]).join(', ');
      s = iv === 1 ? `Toda semana (${list})` : `A cada ${iv} semanas (${list})`;
      break;
    }
    case 'monthly': {
      const d0 = ymd(start)[2], wd = weekday(start);
      const every = iv === 1 ? 'Todo mês' : `A cada ${iv} meses`;
      if (rule.monthBy === 'last') s = `${every}, ${masc(wd) ? 'no último' : 'na última'} ${WD_LONG[wd]}`;
      else if (rule.monthBy === 'nth') {
        const n = Math.ceil(d0 / 7);
        s = `${every}, ${masc(wd) ? `no ${n}º` : `na ${n}ª`} ${WD_LONG[wd]}`;
      } else s = `${every}, no dia ${d0}`;
      break;
    }
    case 'yearly': {
      const [, m0, d0] = ymd(start);
      s = `${iv === 1 ? 'Todo ano' : `A cada ${iv} anos`} em ${pad(d0)}/${pad(m0)}`;
      break;
    }
    default:
      return '';
  }
  if (rule.until) {
    const [y, m, d] = ymd(rule.until);
    s += `, até ${pad(d)}/${pad(m)}/${y}`;
  }
  return s;
}

/* ---------------------------------------------------------
 *  Exportação .ics (Google Agenda, Outlook, celular)
 * ------------------------------------------------------- */
const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const icsText = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsDate = s => s.replace(/-/g, '');
const icsDateTime = (s, t) => `${icsDate(s)}T${t.replace(':', '')}00`;
const enc = new TextEncoder();

// Linhas do .ics têm no máximo 75 bytes; o resto continua na linha seguinte após um espaço
function fold(line) {
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', bytes = 0, limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) { out.push(cur); cur = ''; bytes = 0; limit = 74; }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

export function toICS(items, { stamp = new Date(), name = 'Demandas' } = {}) {
  const st = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Demandas//Agenda//PT-BR',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(name)}`];

  for (const it of items) {
    if (!it.date) continue;
    const timed = !!it.start;
    L.push('BEGIN:VEVENT', `UID:${it.id}@demandas`, `DTSTAMP:${st}`);
    if (timed) {
      const s = toMin(it.start);
      let e = it.end ? toMin(it.end) : s + (it.kind === 'reuniao' ? 60 : 30);
      if (e <= s) e = s + 60;
      const endDate = e >= 1440 ? addDays(it.date, 1) : it.date;
      L.push(`DTSTART:${icsDateTime(it.date, it.start)}`, `DTEND:${icsDateTime(endDate, fromMin(e % 1440))}`);
    } else {
      L.push(`DTSTART;VALUE=DATE:${icsDate(it.date)}`, `DTEND;VALUE=DATE:${icsDate(addDays(it.date, 1))}`);
    }
    L.push(`SUMMARY:${icsText((it.kind === 'demanda' ? 'Prazo: ' : '') + it.title)}`);
    if (it.location) L.push(`LOCATION:${icsText(it.location)}`);
    const desc = [
      it.requester && `Solicitante: ${it.requester}`,
      it.participants && `Participantes: ${it.participants}`,
      it.notes,
    ].filter(Boolean).join('\n\n').slice(0, 4000);
    if (desc) L.push(`DESCRIPTION:${icsText(desc)}`);

    if (it.recur) {
      const r = it.recur;
      const parts = [`FREQ=${r.freq.toUpperCase()}`];
      if (r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
      if (r.freq === 'weekly') {
        parts.push(`BYDAY=${(r.days && r.days.length ? r.days : [weekday(it.date)]).map(d => ICS_DAYS[d]).join(',')}`);
      }
      if (r.freq === 'monthly' && r.monthBy) {
        const n = r.monthBy === 'last' ? -1 : Math.ceil(ymd(it.date)[2] / 7);
        parts.push(`BYDAY=${n}${ICS_DAYS[weekday(it.date)]}`);
      }
      if (r.until) parts.push(`UNTIL=${timed ? icsDateTime(r.until, '23:59') : icsDate(r.until)}`);
      L.push(`RRULE:${parts.join(';')}`);
      for (const s of it.skip || []) {
        L.push(timed ? `EXDATE:${icsDateTime(s, it.start)}` : `EXDATE;VALUE=DATE:${icsDate(s)}`);
      }
    }

    const alarm = m => L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(it.title)}`,
      `TRIGGER:${m < 0 ? '-' : ''}PT${Math.abs(m)}M`, 'END:VALARM');
    if (it.remind != null) {
      // Sem horário, o lembrete é relativo às 9h do dia
      alarm(timed ? -it.remind : 540 - it.remind);
    } else if (it.remindAt && isTime(it.remindAt)) {
      // Lembrete diário: a agenda externa não repete "todo dia até o prazo"; avisa na véspera e no dia
      const m = toMin(it.remindAt) - (timed ? toMin(it.start) : 0);
      alarm(m - 1440);
      alarm(m);
    }
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}
