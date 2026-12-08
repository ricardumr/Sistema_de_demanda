// Desenho das telas: Lista, Agenda (mês/semana/dia), Quadro e Anotações.
import {
  S, userById, isDone, isMeeting, userColor, allTags, passesFilter, durationOf,
  entriesInRange, listEntries, byWhen, matchesSearch, isShared, sharedLabel, prioOf,
} from './state.js';
import {
  $, $$, esc, norm, cap, firstLine, todayS, nowMinutes, fmtDate, fmtShort, fmtLong, fmtTime,
  initials, isUrl, tagHue, STATUS_LABEL, PRIO_LABEL, WD_ABBR,
} from './util.js';
import { addDays, weekday, toMin, describeRule, nextOccurrence } from './recur.js';
import { renderDashboard } from './painel.js';
import { urgency, urgencyLabel } from './urgency.js';

export const HOUR_H = 44;   // altura de uma hora na visão de semana/dia (px)
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export const ICON = {
  cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h10l4 4v12H5z"/><path d="M8 13h8M8 17h5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  repeat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
  people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
  video: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3"/></svg>',
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
};

/* ---------------- pedaços reutilizados ---------------- */
export function avatarHTML(id, extra = '') {
  const u = userById(id);
  if (!u) return '';
  return `<span class="avatar c${userColor(id)} ${extra}" title="${esc(u.name)}">${esc(initials(u.name))}</span>`;
}
const peopleHTML = it => (it.assignees.length ? `<span class="people">${it.assignees.map(id => avatarHTML(id)).join('')}</span>` : '');
const sharedHTML = it => (isShared(it) ? `<span class="shared" title="${esc(sharedLabel(it))}" aria-label="${esc(sharedLabel(it))}">${ICON.share}</span>` : '');
export const tagHTML = t => `<span class="tag" style="--h:${tagHue(t)}">#${esc(t)}</span>`;

function locationHTML(loc) {
  if (isUrl(loc)) return `<a class="loc" href="${esc(loc.trim())}" target="_blank" rel="noopener noreferrer">${ICON.video}Entrar</a>`;
  return `<span class="loc">${ICON.pin}${esc(loc)}</span>`;
}

function checklistHTML(it) {
  if (!it.checklist.length) return '';
  const n = it.checklist.filter(c => c.done).length;
  return `<span class="chk-prog${n === it.checklist.length ? ' full' : ''}" title="Checklist: ${n} de ${it.checklist.length}">${ICON.check}${n}/${it.checklist.length}</span>`;
}

// Prioridade que vale hoje; com "↑" quando subiu sozinha por causa do prazo (lembrete diário)
function prioBadge(it, { button = false } = {}) {
  const ep = prioOf(it);
  const up = ep !== it.prio;
  const tip = (up ? `Subiu de ${PRIO_LABEL[it.prio]} para ${PRIO_LABEL[ep]} porque o prazo está perto. ` : '')
    + (button ? (up ? 'Clique para trocar a prioridade definida.' : 'Clique para trocar a prioridade') : '');
  const label = `${PRIO_LABEL[ep]}${up ? ' ↑' : ''}`;
  return button
    ? `<button type="button" class="badge prio-${ep}${up ? ' up' : ''}" data-act="cycle" title="${esc(tip)}">${label}</button>`
    : `<span class="badge prio-${ep}${up ? ' up' : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</span>`;
}

// Sino do lembrete diário: a cor mostra o quanto o prazo está perto
function dailyHTML(it) {
  const u = urgency(it, todayS());
  if (!u) return '';
  const tip = `${u.level ? urgencyLabel(u) + ' · ' : ''}Lembrete todo dia às ${it.remindAt}${it.startDate ? `, desde ${fmtShort(it.startDate)}` : ''}, até concluir`;
  return `<span class="daily lvl-${u.level}" title="${esc(tip)}" aria-label="${esc(tip)}">${ICON.bell}${esc(it.remindAt)}</span>`;
}

// "05/12 → Sex, 12/12" quando a demanda tem data de início
const periodPrefix = it => (!isMeeting(it) && it.startDate && it.startDate !== it.date ? `${fmtShort(it.startDate)} → ` : '');

const meetingEnd = it => (it.end ? toMin(it.end) : toMin(it.start) + 60);

function notesPlaceholder(it) {
  if (!isMeeting(it)) return 'Anotações desta demanda: o que falar, o que levar, contatos, valores…';
  return it.recur ? 'Anotações da série (valem para todas as ocorrências)…' : 'Ata: pauta, decisões, encaminhamentos…';
}

// Linha de demanda/reunião (Lista, painel do dia e Anotações)
export function itemHTML({ it, date }, { withNotes = false } = {}) {
  const t = todayS();
  const meeting = isMeeting(it);
  const done = !meeting && isDone(it);
  const overdue = !meeting && !done && it.date && it.date < t;
  const past = meeting && date && (date < t || (date === t && it.start && meetingEnd(it) <= nowMinutes()));
  const cls = ['task', `prio-${meeting ? it.prio : prioOf(it)}`, `kind-${it.kind}`];
  if (done) cls.push('done');
  if (overdue) cls.push('overdue');
  if (past) cls.push('past');
  if (withNotes) cls.push('with-notes');

  const lead = meeting
    ? `<span class="kind-ico" title="Reunião">${ICON.people}</span>`
    : `<button type="button" class="check" data-act="toggle" aria-pressed="${done}" aria-label="${done ? 'Reabrir' : 'Concluir'}: ${esc(it.title)}"></button>`;

  const meta = [];
  if (!meeting && !done && it.status !== 'afazer') meta.push(`<span class="status st-${it.status}">${STATUS_LABEL[it.status]}</span>`);
  if (!meeting) meta.push(prioBadge(it, { button: true }));
  const when = date ? periodPrefix(it) + fmtDate(date) + (it.start ? ` · ${fmtTime(it.start, it.end)}` : '') : (withNotes ? 'Sem data' : '');
  if (when) meta.push(`<span class="due">${ICON.cal}${esc(when)}</span>`);
  if (!meeting && !done) meta.push(dailyHTML(it));
  if (it.recur) meta.push(`<span class="ico" title="${esc(describeRule(it.recur, it.date))}">${ICON.repeat}</span>`);
  meta.push(sharedHTML(it));
  if (meeting && it.location) meta.push(locationHTML(it.location));
  if (!meeting && it.requester) meta.push(`<span class="req" title="Solicitante">de ${esc(it.requester)}</span>`);
  meta.push(checklistHTML(it));
  meta.push(...it.tags.map(tagHTML));
  if (!withNotes && it.notes.trim()) meta.push(`<span class="has-notes" title="Tem anotações">${ICON.note}</span>`);
  const fl = withNotes ? '' : firstLine(it.notes);

  return `
    <li class="${cls.join(' ')}" data-id="${esc(it.id)}" data-occ="${esc(date || '')}">
      ${lead}
      <div class="t-body" data-act="edit">
        <div class="t-title">${esc(it.title)}</div>
        <div class="t-meta">${meta.join('')}</div>
        ${fl ? `<div class="t-notes">${esc(fl)}</div>` : ''}
      </div>
      ${peopleHTML(it)}
      ${withNotes ? `<textarea class="task-notes" name="item-notes" rows="2" aria-label="Anotações de ${esc(it.title)}" placeholder="${esc(notesPlaceholder(it))}">${esc(it.notes)}</textarea>` : ''}
    </li>`;
}

function looseNoteHTML(n) {
  const open = S.items.filter(it => isMeeting(it) || !isDone(it))
    .map(it => ({ it, date: it.date })).sort(byWhen);
  return `
    <article class="note" data-note="${esc(n.id)}">
      <div class="note-head">
        ${n.createdBy ? avatarHTML(n.createdBy, 'sm') : ''}
        ${n.date ? `<span class="note-when">${ICON.cal}de ${esc(fmtShort(n.date))}</span>` : ''}
        <select class="note-link" name="note-link" data-nact="link" aria-label="Vincular a uma demanda ou reunião">
          <option value="">Vincular a uma demanda ou reunião…</option>
          ${open.map(({ it }) => `<option value="${esc(it.id)}">${isMeeting(it) ? 'Reunião: ' : ''}${esc(it.title)}${it.date ? ' — ' + esc(fmtShort(it.date)) : ''}</option>`).join('')}
        </select>
        <span class="spacer"></span>
        <button type="button" class="icon-btn sm danger" data-nact="del" aria-label="Excluir anotação" title="Excluir anotação">${ICON.trash}</button>
      </div>
      <textarea class="note-text" name="note-text" rows="2" aria-label="Texto da anotação" placeholder="Ideia, recado, lembrete…">${esc(n.text)}</textarea>
    </article>`;
}

/* ---------------- Lista ---------------- */
const GROUPS = [
  ['atrasadas', 'Atrasadas'], ['hoje', 'Hoje'], ['amanha', 'Amanhã'],
  ['semana', 'Próximos 7 dias'], ['depois', 'Mais adiante'], ['semdata', 'Sem data'],
];

function groupOf(date, t) {
  if (!date) return 'semdata';
  if (date < t) return 'atrasadas';
  if (date === t) return 'hoje';
  if (date === addDays(t, 1)) return 'amanha';
  if (date <= addDays(t, 7)) return 'semana';
  return 'depois';
}

function renderSummary() {
  const t = todayS();
  const dem = S.items.filter(it => !isMeeting(it) && !isDone(it));
  const late = dem.filter(it => it.date && it.date < t).length;
  const forToday = dem.filter(it => it.date === t).length;
  const waiting = dem.filter(it => it.status === 'aguardando').length;
  const high = dem.filter(it => prioOf(it) === 'alta').length;
  const meetings = entriesInRange(t, t, { filter: false }).filter(e => isMeeting(e.it)).length;
  $('#summary').innerHTML = dem.length || meetings ? [
    `<b>${dem.length}</b> em aberto`,
    late ? `<b class="late">${late}</b> atrasada(s)` : '',
    `<b>${forToday}</b> para hoje`,
    meetings ? `<b>${meetings}</b> reunião(ões) hoje` : '',
    waiting ? `<b>${waiting}</b> aguardando` : '',
    `<b>${high}</b> de prioridade alta`,
  ].filter(Boolean).join(' · ') : '';
}

function renderList() {
  const t = todayS();
  const entries = listEntries();
  const open = entries.filter(e => isMeeting(e.it) || !isDone(e.it));
  const done = entries.filter(e => !isMeeting(e.it) && isDone(e.it)).sort((a, b) => (b.it.doneAt || 0) - (a.it.doneAt || 0));

  let html = '';
  for (const [key, label] of GROUPS) {
    const items = open.filter(e => groupOf(e.date, t) === key).sort(byWhen);
    if (!items.length) continue;
    html += `
      <section class="group${key === 'atrasadas' ? ' late' : ''}">
        <div class="group-head"><h3>${label}</h3><span class="count">${items.length}</span></div>
        <ul class="tasks">${items.map(e => itemHTML(e)).join('')}</ul>
      </section>`;
  }
  if (done.length) {
    html += `
      <section class="group">
        <div class="group-head">
          <h3>Concluídas</h3><span class="count">${done.length}</span><span class="spacer"></span>
          <button type="button" class="btn-link" data-act="toggle-done">${S.ui.showDone ? 'Ocultar' : 'Mostrar'}</button>
          <button type="button" class="btn-link" data-act="clear-done">Limpar</button>
        </div>
        ${S.ui.showDone ? `<ul class="tasks">${done.map(e => itemHTML(e)).join('')}</ul>` : ''}
      </section>`;
  }
  if (!html) {
    html = S.items.length
      ? '<div class="empty"><b>Nada encontrado</b>Ajuste a busca ou os filtros.</div>'
      : '<div class="empty"><b>Nada cadastrado ainda</b>Digite no campo acima e aperte <kbd>Enter</kbd>. Ex.: <i>Reunião com fornecedor sexta 14h</i></div>';
  }
  $('#lista').innerHTML = html;
}

/* ---------------- Agenda ---------------- */
export const weekOf = d => { const s = addDays(d, -weekday(d)); return Array.from({ length: 7 }, (_, i) => addDays(s, i)); };

function renderAgenda() {
  const mode = S.ui.calMode;
  $$('#calMode button').forEach(b => {
    const on = b.dataset.m === mode;
    b.classList.toggle('sel', on);
    b.setAttribute('aria-checked', on);
  });
  $('#calMonth').hidden = mode !== 'mes';
  $('#calWeek').hidden = mode === 'mes';
  if (mode === 'mes') renderMonth();
  else renderWeek(mode === 'dia' ? [S.ui.selDay] : weekOf(S.ui.selDay));
  $('#dayPanel').hidden = mode === 'semana';
  if (mode !== 'semana') renderDayPanel();
}

const cellSort = (a, b) => (isDone(a.it) && !isMeeting(a.it)) - (isDone(b.it) && !isMeeting(b.it)) || byWhen(a, b);

function pillHTML({ it, date, ghost }) {
  const meeting = isMeeting(it);
  const cls = ['pill', meeting ? 'kind-reuniao' : `prio-${ghost ? it.prio : prioOf(it)}`];
  if (!meeting && isDone(it)) cls.push('done');
  if (ghost) cls.push('ghost');
  const tip = `${it.start ? fmtTime(it.start, it.end) + ' · ' : ''}${it.title}${ghost ? ' (prevista)' : ''}${it.notes.trim() ? ' — tem anotações' : ''}`;
  return `<div class="${cls.join(' ')}"${it.recur ? '' : ' draggable="true"'} data-act="edit" data-id="${esc(it.id)}" data-occ="${date}" title="${esc(tip)}">${it.recur ? ICON.repeat : ''}${it.start ? `<b>${it.start}</b> ` : ''}${esc(it.title)}</div>`;
}

function dotClass({ it, ghost }) {
  const c = isMeeting(it) ? 'kind-reuniao' : `prio-${ghost ? it.prio : prioOf(it)}`;
  return `${c}${!isMeeting(it) && isDone(it) ? ' done' : ''}${ghost ? ' ghost' : ''}`;
}

function renderMonth() {
  const m0 = S.ui.calMonth;
  const [y, m] = m0.split('-').map(Number);
  const t = todayS();
  $('#calTitle').textContent = `${cap(MONTHS[m - 1])} de ${y}`;
  const dim = new Date(y, m, 0).getDate();
  const startWd = weekday(m0);
  const weeks = Math.ceil((startWd + dim) / 7);
  const gridStart = addDays(m0, -startWd);
  const byDay = new Map();
  for (const e of entriesInRange(gridStart, addDays(gridStart, weeks * 7 - 1))) {
    if (!byDay.has(e.date)) byDay.set(e.date, []);
    byDay.get(e.date).push(e);
  }

  let html = '';
  for (let i = 0; i < weeks * 7; i++) {
    const ds = addDays(gridStart, i);
    const list = (byDay.get(ds) || []).sort(cellSort);
    const cls = ['cal-cell'];
    if (ds.slice(0, 7) !== m0.slice(0, 7)) cls.push('other');
    if (ds === t) cls.push('today');
    if (ds === S.ui.selDay) cls.push('sel');
    const pills = list.map(pillHTML);
    const dots = list.slice(0, 4).map(e => `<span class="dot ${dotClass(e)}"></span>`);
    let label = fmtLong(ds);
    if (list.length) label += `, ${list.length} item(ns)`;
    html += `
      <div class="${cls.join(' ')}" data-act="day" data-date="${ds}" role="button" tabindex="0" aria-label="${esc(label)}">
        <span class="num">${Number(ds.slice(8))}</span>
        ${pills.slice(0, 3).join('')}
        ${pills.length > 3 ? `<span class="more">+${pills.length - 3} mais</span>` : ''}
        ${dots.length ? `<div class="dots">${dots.join('')}</div>` : ''}
      </div>`;
  }
  $('#calGrid').innerHTML = html;
}

function weekTitle(days) {
  const [y1, m1, d1] = days[0].split('-').map(Number);
  const [y2, m2, d2] = days[days.length - 1].split('-').map(Number);
  if (m1 === m2) return `${d1}–${d2} de ${MONTHS[m1 - 1]} de ${y1}`;
  if (y1 === y2) return `${d1} ${MONTHS[m1 - 1].slice(0, 3)} – ${d2} ${MONTHS[m2 - 1].slice(0, 3)} de ${y2}`;
  return `${d1}/${m1}/${y1} – ${d2}/${m2}/${y2}`;
}

// Eventos que se sobrepõem ficam lado a lado
function layoutDay(evs) {
  evs.sort((a, b) => a.s - b.s || b.e - a.e);
  let cols = [], cluster = [], clusterEnd = -1;
  const flush = () => { for (const ev of cluster) ev.ncols = cols.length; cluster = []; cols = []; };
  for (const ev of evs) {
    if (cluster.length && ev.s >= clusterEnd) flush();
    let c = cols.findIndex(end => end <= ev.s);
    if (c < 0) { c = cols.length; cols.push(ev.e); } else cols[c] = ev.e;
    ev.col = c;
    cluster.push(ev);
    clusterEnd = Math.max(clusterEnd, ev.e);
  }
  if (cluster.length) flush();
  return evs;
}

function evHTML(ev) {
  const { it, date, ghost } = ev;
  const meeting = isMeeting(it);
  const top = ev.s / 60 * HOUR_H;
  const h = Math.max((Math.min(ev.e, 1440) - ev.s) / 60 * HOUR_H, 20);
  const cls = ['ev', meeting ? 'kind-reuniao' : `prio-${ghost ? it.prio : prioOf(it)}`];
  if (!meeting && isDone(it)) cls.push('done');
  if (ghost) cls.push('ghost');
  if (h < 36) cls.push('short');
  const time = fmtTime(it.start, it.end);
  return `<div class="${cls.join(' ')}" data-act="edit" data-id="${esc(it.id)}" data-occ="${date}"${it.recur ? '' : ' draggable="true"'}
    style="top:${top}px;height:${h - 2}px;left:calc(${ev.col / ev.ncols * 100}% + 2px);width:calc(${100 / ev.ncols}% - 4px)"
    title="${esc(`${time} · ${it.title}`)}"><span class="ev-title">${it.recur ? ICON.repeat : ''}${esc(it.title)}</span><span class="ev-time">${time}</span></div>`;
}

function renderWeek(days) {
  const t = todayS();
  const el = $('#calWeek');
  $('#calTitle').textContent = days.length === 1 ? `${fmtLong(days[0])} de ${days[0].slice(0, 4)}` : weekTitle(days);
  const allDay = new Map(), timed = new Map();
  for (const e of entriesInRange(days[0], days[days.length - 1])) {
    const map = e.it.start ? timed : allDay;
    if (!map.has(e.date)) map.set(e.date, []);
    map.get(e.date).push(e);
  }
  const head = days.map(d => `
    <button type="button" class="wk-day${d === t ? ' today' : ''}" data-act="goday" data-date="${d}" title="Ver o dia">
      <span class="wk-wd">${WD_ABBR[weekday(d)]}</span><span class="wk-num">${Number(d.slice(8))}</span>
    </button>`).join('');
  const ad = days.map(d => `<div class="wk-ad" data-date="${d}">${(allDay.get(d) || []).sort(cellSort).map(pillHTML).join('')}</div>`).join('');
  const hours = Array.from({ length: 23 }, (_, i) => `<span style="top:${(i + 1) * HOUR_H}px">${String(i + 1).padStart(2, '0')}:00</span>`).join('');
  const cols = days.map(d => {
    const evs = layoutDay((timed.get(d) || []).map(e => ({ ...e, s: toMin(e.it.start), e: toMin(e.it.start) + durationOf(e.it) })));
    const now = d === t ? `<div class="now-line" style="top:${nowMinutes() / 60 * HOUR_H}px"></div>` : '';
    return `<div class="wk-col${d === t ? ' today' : ''}" data-date="${d}" title="Clique num horário vazio para criar">${evs.map(evHTML).join('')}${now}</div>`;
  }).join('');

  const prevScroll = $('#wkScroll', el)?.scrollTop;
  el.style.setProperty('--n', days.length);
  el.innerHTML = `
    <div class="wk-row wk-head"><div class="wk-gut"></div>${head}</div>
    <div class="wk-row wk-allday"><div class="wk-gut">dia<br>todo</div>${ad}</div>
    <div class="wk-scroll" id="wkScroll">
      <div class="wk-row wk-body" style="height:${24 * HOUR_H}px"><div class="wk-gut wk-hours">${hours}</div>${cols}</div>
    </div>`;
  $('#wkScroll', el).scrollTop = prevScroll ?? (days.includes(t) ? Math.max(0, (nowMinutes() / 60 - 2) * HOUR_H) : 7 * HOUR_H);
}

export function updateNowLine() {
  const line = $('#calWeek .now-line');
  if (line) line.style.top = `${nowMinutes() / 60 * HOUR_H}px`;
}

function renderDayPanel() {
  const d = S.ui.selDay;
  const list = entriesInRange(d, d).sort(byWhen);
  const loose = S.notes.filter(n => n.date === d);
  $('#dayPanel').innerHTML = `
    <div class="dp-head">
      <h3>${esc(fmtLong(d))}</h3><span class="spacer"></span>
      <button type="button" class="btn-ghost sm" data-act="new-at" data-date="${d}">+ Novo neste dia</button>
    </div>
    <div class="panel-sec">
      <h4>Demandas e reuniões do dia, com anotações</h4>
      ${list.length
        ? `<ul class="tasks">${list.map(e => itemHTML(e, { withNotes: true })).join('')}</ul>`
        : '<p class="hint">Nada neste dia. Digite no campo do topo — já entra com esta data.</p>'}
    </div>
    ${loose.length ? `
      <div class="panel-sec">
        <h4>Anotações soltas deste dia</h4>
        <div class="notes-list">${loose.map(looseNoteHTML).join('')}</div>
      </div>` : ''}`;
}

/* ---------------- Quadro (Kanban) ---------------- */
export const BOARD_COLS = [['afazer', 'A fazer'], ['andamento', 'Em andamento'], ['aguardando', 'Aguardando'], ['concluida', 'Concluída']];

function cardHTML(it) {
  const t = todayS();
  const overdue = !isDone(it) && it.date && it.date < t;
  const meta = [prioBadge(it)];
  if (it.date) meta.push(`<span class="due${overdue ? ' late' : ''}">${ICON.cal}${esc(periodPrefix(it) + fmtDate(it.date))}${it.start ? ` · ${it.start}` : ''}</span>`);
  if (!isDone(it)) meta.push(dailyHTML(it));
  if (it.recur) meta.push(`<span class="ico" title="${esc(describeRule(it.recur, it.date))}">${ICON.repeat}</span>`);
  meta.push(sharedHTML(it));
  meta.push(checklistHTML(it));
  if (it.notes.trim()) meta.push(`<span class="has-notes" title="Tem anotações">${ICON.note}</span>`);
  const foot = it.tags.length || it.assignees.length
    ? `<div class="bc-foot">${it.tags.map(tagHTML).join('')}<span class="spacer"></span>${peopleHTML(it)}</div>` : '';
  return `
    <article class="bcard prio-${prioOf(it)}${isDone(it) ? ' done' : ''}" draggable="true" data-act="edit" data-id="${esc(it.id)}" tabindex="0" aria-label="${esc(it.title)}">
      <div class="bc-title">${esc(it.title)}</div>
      ${it.requester ? `<div class="bc-req">de ${esc(it.requester)}</div>` : ''}
      <div class="t-meta">${meta.join('')}</div>
      ${foot}
    </article>`;
}

function renderBoard() {
  const cutoff = Date.now() - 14 * 864e5;
  const list = S.items.filter(it => !isMeeting(it) && passesFilter(it));
  $('#board').innerHTML = BOARD_COLS.map(([st, label]) => {
    let cards = list.filter(it => it.status === st);
    if (st === 'concluida') cards = cards.filter(it => (it.doneAt || 0) >= cutoff).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    else cards = cards.map(it => ({ it, date: it.date })).sort(byWhen).map(e => e.it);
    return `
      <section class="col st-${st}" data-status="${st}" aria-label="${label}">
        <header class="col-head"><span class="col-dot"></span><h3>${label}</h3><span class="count">${cards.length}</span></header>
        <div class="col-body">${cards.map(cardHTML).join('') || '<p class="col-empty">Arraste cartões para cá</p>'}</div>
      </section>`;
  }).join('');
}

/* ---------------- Anotações ---------------- */
function renderNotes() {
  const t = todayS();
  const q = norm(S.ui.noteSearch.trim());
  const entries = [];
  for (const it of S.items) {
    if (!isMeeting(it) && isDone(it)) continue;
    if (!matchesSearch(it, q)) continue;
    if (S.ui.notesOnlyWith && !it.notes.trim()) continue;
    let date = it.date;
    if (isMeeting(it) && it.recur) date = nextOccurrence(it, addDays(t, -1), t) || it.date;
    entries.push({ it, date });
  }
  const groupFor = e => (isMeeting(e.it) && e.date && e.date < t ? 'passadas' : groupOf(e.date, t));
  let html = '';
  for (const [key, label] of [...GROUPS, ['passadas', 'Reuniões que já aconteceram']]) {
    const items = entries.filter(e => groupFor(e) === key).sort(byWhen);
    if (key === 'passadas') items.reverse();
    if (!items.length) continue;
    html += `
      <section class="group${key === 'atrasadas' ? ' late' : ''}">
        <div class="group-head"><h3>${label}</h3><span class="count">${items.length}</span></div>
        <ul class="tasks">${items.map(e => itemHTML(e, { withNotes: true })).join('')}</ul>
      </section>`;
  }

  const doneWithNotes = S.items.filter(it => !isMeeting(it) && isDone(it) && it.notes.trim() && matchesSearch(it, q))
    .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  if (doneWithNotes.length) {
    html += `
      <section class="group">
        <div class="group-head">
          <h3>Concluídas com anotações</h3><span class="count">${doneWithNotes.length}</span><span class="spacer"></span>
          <button type="button" class="btn-link" data-act="toggle-done-notes">${S.ui.showDoneNotes ? 'Ocultar' : 'Mostrar'}</button>
        </div>
        ${S.ui.showDoneNotes ? `<ul class="tasks">${doneWithNotes.map(it => itemHTML({ it, date: it.date }, { withNotes: true })).join('')}</ul>` : ''}
      </section>`;
  }
  if (!html) {
    html = !S.items.length
      ? '<div class="empty"><b>Nada cadastrado ainda</b>Cadastre no campo acima — cada demanda e reunião ganha o seu bloco de anotações.</div>'
      : q ? '<div class="empty"><b>Nada encontrado</b>Tente outra palavra na busca.</div>'
        : '<div class="empty"><b>Nenhum item com anotações</b>Escolha “Todas” para escrever no item que quiser.</div>';
  }
  $('#notesList').innerHTML = html;

  const loose = S.notes
    .filter(n => !q || norm(n.text).includes(q) || n._local)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  $('#looseList').innerHTML = loose.length
    ? `<div class="notes-list">${loose.map(looseNoteHTML).join('')}</div>`
    : '<p class="hint">Para ideias e lembretes que ainda não são de nenhuma demanda. Depois é só vincular.</p>';
}

/* ---------------- moldura ---------------- */
let filterSig = '';
function renderFilterOptions() {
  const tags = allTags();
  const anyShared = S.items.some(isShared);
  const sig = JSON.stringify([S.users, S.me?.id, tags, anyShared]);
  if (sig !== filterSig) {
    filterSig = sig;
    $('#fPeople').innerHTML = '<option value="">Todas as pessoas</option>' +
      S.users.map(u => `<option value="${u.id}">${u.id === S.me?.id ? 'Comigo' : `Com ${esc(u.name.split(/\s+/)[0])}`}</option>`).join('') +
      '<option value="none">Sem responsável</option>' +
      (anyShared ? '<option value="shared">Compartilhadas</option><option value="private">Só minhas (não compartilhadas)</option>' : '');
    $('#fTag').innerHTML = '<option value="">Todas as etiquetas</option>' + tags.map(t => `<option value="${esc(t)}">#${esc(t)}</option>`).join('');
  }
  if (S.filters.tag && !tags.includes(S.filters.tag)) S.filters.tag = '';
  if (!anyShared && ['shared', 'private'].includes(S.filters.people)) S.filters.people = '';
  $('#fPeople').value = S.filters.people;
  $('#fTag').value = S.filters.tag;
  $('#fTag').hidden = !tags.length;
}

function renderMe() {
  if (!S.me) return;
  const av = $('#meAvatar');
  av.textContent = initials(S.me.name);
  av.className = `avatar c${userColor(S.me.id)}`;
  $('#meName').textContent = S.me.name;
  $('#meUser').textContent = `@${S.me.username}`;
  const n = S.requests.incoming.length;
  $('#reqDot').hidden = !n;
  $('#friendsBadge').hidden = !n;
  $('#friendsBadge').textContent = n;
  $('#btnMenu').setAttribute('aria-label', n ? `Menu da conta (${n} pedido(s) de amizade)` : 'Menu da conta');
}

function renderView() {
  const v = S.ui.view;
  $$('.tab').forEach(b => {
    b.classList.toggle('active', b.dataset.view === v);
    b.setAttribute('aria-current', b.dataset.view === v ? 'page' : 'false');
  });
  $$('.view').forEach(el => el.classList.toggle('active', el.id === `view-${v}`));
  $('#filters').hidden = !['lista', 'agenda', 'quadro'].includes(v);
  $('#quickForm').hidden = v === 'painel';
  document.body.dataset.view = v;
}

export function autosize(el) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}
const autosizeAll = () => $$('.view.active .note-text, .view.active .task-notes').forEach(autosize);

// Se a pessoa estiver escrevendo numa anotação, guarda onde estava o cursor
function captureFocus() {
  const a = document.activeElement;
  if (!a?.matches?.('.note-text, .task-notes')) return null;
  const where = ['#dayPanel', '#notesList', '#looseList'].find(sel => $(sel)?.contains(a));
  if (!where) return null;
  const isNote = a.matches('.note-text');
  const id = isNote ? a.closest('[data-note]').dataset.note : a.closest('[data-id]').dataset.id;
  return {
    selector: isNote ? `${where} [data-note="${id}"] .note-text` : `${where} [data-id="${id}"] .task-notes`,
    s: a.selectionStart, e: a.selectionEnd,
  };
}

export function render() {
  if (!S.me) return;
  const focus = captureFocus();
  renderMe();
  renderView();
  renderFilterOptions();
  switch (S.ui.view) {
    case 'lista': renderSummary(); renderList(); break;
    case 'agenda': renderAgenda(); break;
    case 'quadro': renderBoard(); break;
    case 'notas': renderNotes(); break;
    case 'painel': renderDashboard(); break;
  }
  autosizeAll();
  if (focus) {
    const el = $(focus.selector);
    if (el) { el.focus(); el.setSelectionRange(focus.s, focus.e); }
  }
}
