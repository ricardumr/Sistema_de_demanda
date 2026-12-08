// Painel: indicadores e gráficos simples (uma série, uma cor; dica ao passar o mouse; tabela equivalente).
import { S, isDone, isMeeting, userById, itemById, entriesInRange, durationOf, prioOf } from './state.js';
import { $, esc, todayS, fmtShort, fmtDate, STATUS_LABEL, PRIO_LABEL } from './util.js';
import { addDays, weekday, localToday } from './recur.js';

const fmtNum = n => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const mondayOf = d => addDays(d, -((weekday(d) + 6) % 7));

function niceMax(v) {
  if (v <= 4) return Math.max(v, 1) <= 2 ? 2 : 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function kpi(label, value, sub = '', mod = '') {
  return `<div class="kpi card ${mod}"><span class="kpi-label">${label}</span><span class="kpi-value">${value}</span>${sub ? `<span class="kpi-sub">${sub}</span>` : ''}</div>`;
}

function tableHTML(head, rows) {
  return `<table class="viz-table" hidden>
    <thead><tr>${head.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr>${r.map((c, i) => (i ? `<td>${esc(c)}</td>` : `<th scope="row">${esc(c)}</th>`)).join('')}</tr>`).join('')}</tbody>
  </table>`;
}

function figure(title, sub, chart, table) {
  return `<figure class="viz card">
    <figcaption><h3>${title}</h3>${sub ? `<p>${sub}</p>` : ''}</figcaption>
    ${chart}
    <button type="button" class="btn-link sm viz-toggle" data-viz-table aria-expanded="false">Ver tabela</button>
    ${table}
  </figure>`;
}

// Colunas verticais (série única): valor rotulado só na última e na maior; o resto na dica e na tabela
function columnChart(points, unit) {
  const max = niceMax(Math.max(0, ...points.map(p => p.value)));
  const top = Math.max(...points.map(p => p.value));
  const ticks = max >= 2 ? [0, max / 2, max] : [0, max];
  const grid = ticks.map(t => `<div class="cc-tick" style="bottom:${t / max * 100}%"><span>${fmtNum(t)}</span></div>`).join('');
  const cols = points.map((p, i) => {
    const showVal = p.value > 0 && (i === points.length - 1 || p.value === top);
    return `<div class="cc-slot" tabindex="0" data-tip-label="${esc(p.label)}" data-tip-value="${esc(`${p.value} ${unit}`)}" aria-label="${esc(`${p.label}: ${p.value} ${unit}`)}">
      <div class="cc-bar${i === points.length - 1 ? ' current' : ''}" style="height:${p.value / max * 100}%">${showVal ? `<span class="cc-val">${p.value}</span>` : ''}</div>
    </div>`;
  }).join('');
  const xs = points.map(p => `<span>${esc(p.short)}</span>`).join('');
  return `<div class="cc">
    <div class="cc-plot">${grid}<div class="cc-cols">${cols}</div></div>
    <div class="cc-x">${xs}</div>
  </div>`;
}

// Barras horizontais (série única), valor na ponta
function barList(rows, unit) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return `<div class="hb">${rows.map(r => `
    <div class="hb-row" tabindex="0" data-tip-label="${esc(r.label)}" data-tip-value="${esc(`${r.value} ${unit}`)}" aria-label="${esc(`${r.label}: ${r.value} ${unit}`)}">
      <span class="hb-name">${esc(r.label)}</span>
      <span class="hb-area"><span class="hb-bar" style="--v:${r.value / max}"></span><span class="hb-val">${r.value}</span></span>
    </div>`).join('')}</div>`;
}

export function renderDashboard() {
  const t = todayS();
  const person = S.ui.dashPerson ? Number(S.ui.dashPerson) : null;
  const forPerson = it => person == null || it.assignees.includes(person);
  const dem = S.items.filter(it => !isMeeting(it) && forPerson(it));
  const open = dem.filter(it => !isDone(it));
  const late = open.filter(it => it.date && it.date < t).sort((a, b) => a.date.localeCompare(b.date));
  const comps = S.completions.filter(c => person == null || c.userId === person);

  // Concluídas: últimos 7 dias contra os 7 anteriores
  const now = Date.now();
  const last7 = comps.filter(c => c.at >= now - 7 * 864e5).length;
  const prev7 = comps.filter(c => c.at < now - 7 * 864e5 && c.at >= now - 14 * 864e5).length;
  const delta = last7 - prev7;
  const deltaTxt = delta === 0 ? 'igual aos 7 dias anteriores' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)} vs. 7 dias anteriores`;

  // Tempo até concluir (demandas que não se repetem, concluídas nos últimos 30 dias)
  const recent = dem.filter(it => isDone(it) && !it.recur && it.doneAt >= now - 30 * 864e5 && it.createdAt);
  const avgDays = recent.length ? recent.reduce((s, it) => s + (it.doneAt - it.createdAt), 0) / recent.length / 864e5 : null;

  // Reuniões desta semana (segunda a domingo)
  const mon = mondayOf(t);
  const meetings = entriesInRange(mon, addDays(mon, 6), { filter: false })
    .filter(e => isMeeting(e.it) && forPerson(e.it));
  const meetHours = meetings.reduce((s, e) => s + durationOf(e.it), 0) / 60;

  const kpis = `<div class="kpis">
    ${kpi('Em aberto', open.length, `${open.filter(it => it.status === 'aguardando').length} aguardando terceiros`)}
    ${kpi('Atrasadas', late.length, late.length ? '<span class="sdot"></span>precisam de atenção' : 'nenhuma atrasada', late.length ? 'is-late' : '')}
    ${kpi('Concluídas em 7 dias', last7, deltaTxt)}
    ${kpi('Tempo médio até concluir', avgDays == null ? '—' : avgDays < 1 ? 'menos de 1 dia' : `${fmtNum(avgDays)} ${avgDays < 1.05 ? 'dia' : 'dias'}`, 'últimos 30 dias')}
    ${kpi('Reuniões nesta semana', meetings.length, meetings.length ? `${fmtNum(meetHours)} h no total` : 'agenda livre')}
  </div>`;

  // Concluídas por semana: 8 semanas
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(mon, (i - 7) * 7));
  const perWeek = weeks.map(w => {
    const end = addDays(w, 6);
    const n = comps.filter(c => { const d = localToday(new Date(c.at)); return d >= w && d <= end; }).length;
    return { label: `Semana de ${fmtShort(w)}`, short: fmtShort(w), value: n };
  });
  perWeek[perWeek.length - 1].short = 'Esta';

  const byStatus = ['afazer', 'andamento', 'aguardando'].map(s => ({ label: STATUS_LABEL[s], value: open.filter(it => it.status === s).length }));
  const byPrio = ['alta', 'media', 'baixa'].map(p => ({ label: PRIO_LABEL[p], value: open.filter(it => prioOf(it) === p).length }));
  const byPerson = [
    ...S.users.map(u => ({ label: u.name, value: open.filter(it => it.assignees.includes(u.id)).length })),
    { label: 'Sem responsável', value: open.filter(it => !it.assignees.length).length },
  ].sort((a, b) => b.value - a.value);

  const charts = [
    figure('Concluídas por semana', 'Últimas 8 semanas · cada repetição concluída conta',
      columnChart(perWeek, 'concluída(s)'), tableHTML(['Semana', 'Concluídas'], perWeek.map(p => [p.label, p.value]))),
    figure('Em aberto por status', 'Demandas ainda não concluídas',
      barList(byStatus, 'demanda(s)'), tableHTML(['Status', 'Demandas'], byStatus.map(r => [r.label, r.value]))),
    figure('Em aberto por prioridade', '',
      barList(byPrio, 'demanda(s)'), tableHTML(['Prioridade', 'Demandas'], byPrio.map(r => [r.label, r.value]))),
  ];
  if (person == null) {
    charts.push(figure('Em aberto por pessoa', 'Uma demanda com duas pessoas conta para as duas',
      barList(byPerson, 'demanda(s)'), tableHTML(['Pessoa', 'Demandas'], byPerson.map(r => [r.label, r.value]))));
  }

  const lateList = late.length ? `
    <section class="card late-list">
      <h3>Atrasadas</h3>
      <ul>${late.slice(0, 8).map(it => `
        <li data-act="edit" data-id="${esc(it.id)}" tabindex="0">
          <span class="ll-title">${esc(it.title)}</span>
          <span class="ll-meta">${esc(fmtDate(it.date))}${it.assignees.length ? ' · ' + esc(it.assignees.map(id => userById(id)?.name.split(' ')[0]).filter(Boolean).join(', ')) : ''}</span>
        </li>`).join('')}</ul>
      ${late.length > 8 ? `<p class="muted small">e mais ${late.length - 8} na Lista.</p>` : ''}
    </section>` : '';

  const filter = `<div class="dash-filter" role="radiogroup" aria-label="Pessoa">
    <span class="muted small">Mostrar:</span>
    <div class="chips">
      <button type="button" data-dash-person="" class="${person == null ? 'sel' : ''}" role="radio" aria-checked="${person == null}">Todos</button>
      ${S.users.map(u => `<button type="button" data-dash-person="${u.id}" class="${person === u.id ? 'sel' : ''}" role="radio" aria-checked="${person === u.id}">${esc(u.name.split(/\s+/)[0])}</button>`).join('')}
    </div>
  </div>`;

  $('#dash').innerHTML = `${filter}${kpis}<div class="viz-grid">${charts.join('')}</div>${lateList}`;
}

/* ---------------- dica (tooltip) e tabela ---------------- */
let tip;
function showTip(el) {
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'viz-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
  }
  tip.replaceChildren();
  const v = document.createElement('b');
  v.textContent = el.dataset.tipValue;
  const l = document.createElement('span');
  l.textContent = el.dataset.tipLabel;
  tip.append(v, l);
  const r = el.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - 8, Math.max(8, r.left + r.width / 2))}px`;
  tip.style.top = `${r.top + window.scrollY - 8}px`;
  tip.classList.add('show');
}
const hideTip = () => tip?.classList.remove('show');

export function initDashboardEvents(onPerson) {
  const root = $('#dash');
  root.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip-value]'); if (el) showTip(el); });
  root.addEventListener('pointerout', e => { if (e.target.closest('[data-tip-value]')) hideTip(); });
  root.addEventListener('focusin', e => { const el = e.target.closest('[data-tip-value]'); if (el) showTip(el); });
  root.addEventListener('focusout', hideTip);
  root.addEventListener('click', e => {
    const tog = e.target.closest('[data-viz-table]');
    if (tog) {
      const table = tog.parentElement.querySelector('.viz-table');
      table.hidden = !table.hidden;
      tog.textContent = table.hidden ? 'Ver tabela' : 'Ocultar tabela';
      tog.setAttribute('aria-expanded', String(!table.hidden));
      return;
    }
    const p = e.target.closest('[data-dash-person]');
    if (p) onPerson(p.dataset.dashPerson);
  });
}
