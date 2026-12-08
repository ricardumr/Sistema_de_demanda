// Ponto de entrada: login, sincronização em tempo real e todos os eventos da tela.
import { S, itemById, isMeeting, isDone, durationOf, passesFilter, quickPeople, isOwner, prioOf } from './state.js';
import { $, $$, esc, toast, todayS, fmtDate, uid, download, PRIO_LABEL } from './util.js';
import { addDays, toMin, fromMin, toICS, pad } from './recur.js';
import { parseQuick } from './parse.js';
import { api, startPolling, setUnauthorizedHandler, setVerifyHandler } from './api.js';
import { initAuthFlows, showVerify } from './authflow.js';
import { render, autosize, updateNowLine, HOUR_H, ICON } from './views.js';
import * as A from './actions.js';
import { openNew, openEdit, openAccount, initDialog, refreshActivityIfOpen } from './dialog.js';
import { startReminders, toggleReminders, bellState } from './reminders.js';
import { initDashboardEvents } from './painel.js';
import { initFriends, openFriends, renderFriends } from './friends.js';
import { registerSW, syncPush, disablePush } from './push.js';
import { initPushDialog, openPushDialog } from './pushdlg.js';

const PRIO_CYCLE = { alta: 'media', media: 'baixa', baixa: 'alta' };
const qText = $('#qText'), qDate = $('#qDate'), qTime = $('#qTime'), qPreview = $('#qPreview');

let stopEvents = null;
let started = false;
let online = true;
let authMode = 'login';

/* =========================================================
 *  Carregamento, login e primeiro acesso
 * ======================================================= */
function showBoot(msg, retry = false) {
  $('#auth').hidden = true;
  $('#app').hidden = true;
  $('#boot').hidden = false;
  $('#bootMsg').innerHTML = esc(msg) + (retry ? ' <button type="button" class="btn-ghost sm" id="bootRetry">Tentar de novo</button>' : '');
  $('#bootRetry')?.addEventListener('click', () => { showBoot('Carregando…'); boot(); });
}

// signup: criar conta (também no primeiro acesso, com o banco vazio)
function showAuth(signup) {
  authMode = signup ? 'signup' : 'login';
  $('#boot').hidden = true;
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#authForm').hidden = false;
  $('#forgotForm').hidden = true;
  $('#verifyForm').hidden = true;
  $('#authNameField').hidden = !signup;
  $('#authName').required = signup;
  $('#authEmailField').hidden = !signup;
  $('#authEmail').required = signup;
  $('#authForgotRow').hidden = signup;
  $('#authUserLabel').textContent = signup ? 'Usuário' : 'Usuário ou email';
  $('#authIntro').textContent = signup
    ? 'Crie a sua conta. Depois, em Amigos, adicione as pessoas com quem quer dividir demandas.'
    : 'Entre com seu usuário (ou email) e senha.';
  $('#authSubmit').textContent = signup ? 'Criar conta e entrar' : 'Entrar';
  $('#authPass').autocomplete = signup ? 'new-password' : 'current-password';
  $('#authSwitchText').textContent = signup ? 'Já tem conta?' : 'Não tem conta?';
  $('#authSwitch').textContent = signup ? 'Entrar' : 'Criar conta';
  $('#authError').textContent = '';
  (signup ? $('#authName') : $('#authUser')).focus();
}
$('#authSwitch').addEventListener('click', () => showAuth(authMode === 'login'));

$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#authSubmit');
  btn.disabled = true;
  $('#authError').textContent = '';
  try {
    const body = { username: $('#authUser').value.trim(), password: $('#authPass').value };
    if (authMode === 'signup') {
      body.name = $('#authName').value.trim();
      body.email = $('#authEmail').value.trim();
    }
    const r = await api('POST', authMode === 'signup' ? '/api/signup' : '/api/login', body);
    $('#authPass').value = '';
    enter(r, { send: !r.codePending });
  } catch (err) {
    $('#authError').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

// Depois de entrar (login, conta nova, senha redefinida ou email confirmado): com envio de email
// configurado, quem ainda não confirmou o email vai para a tela do código; os outros, para o sistema.
// send: já envia o primeiro código. msg: aviso depois de abrir o sistema.
function enter(r, { send = false, msg = '' } = {}) {
  S.me = r.user;
  S.mail = !!r.mail;
  if (r.mail && !r.user.emailVerified) {
    if (stopEvents) { stopEvents(); stopEvents = null; }
    for (const d of $$('dialog[open]')) d.close();
    showVerify(r, { send });
    return;
  }
  return startApp().then(() => { if (msg) toast(msg); });
}

initAuthFlows({ onLoggedIn: (r, msg) => enter(r, { msg }), showLogin: () => showAuth(false), logout: () => logout() });

// O servidor passou a exigir a confirmação (ex.: o envio de email foi ligado com a página aberta)
setVerifyHandler(async () => {
  try {
    const r = await api('GET', '/api/session');
    enter(r, { send: !r.codePending });
  } catch { /* sem conexão: tenta de novo na próxima ação */ }
});

setUnauthorizedHandler(() => {
  if (stopEvents) { stopEvents(); stopEvents = null; }
  S.me = null;
  for (const d of $$('dialog[open]')) d.close();
  showAuth(false);
});

async function logout() {
  A.flushAll();
  await disablePush().catch(() => {});   // este aparelho para de receber as notificações desta conta
  try { await api('POST', '/api/logout'); } catch { /* sem conexão: sai mesmo assim */ }
  if (stopEvents) { stopEvents(); stopEvents = null; }
  S.me = null;
  S.items = [];
  S.notes = [];
  S.friends = [];
  S.requests = { incoming: [], outgoing: [] };
  for (const d of $$('dialog[open]')) d.close();
  showAuth(false);
}

async function startApp() {
  $('#boot').hidden = true;
  $('#auth').hidden = true;
  $('#app').hidden = false;
  if (!(await A.refresh())) return;
  if (!stopEvents) stopEvents = startPolling({ onChange, onStatus });
  if (!started) {
    started = true;
    startReminders(openEdit);
    setInterval(tick, 30000);
    registerSW().then(syncPush);
  }
  syncQuick();
  updateBell();
  checkLocalImport();
  if (matchMedia('(min-width: 721px)').matches) qText.focus();
  openFromUrl(location.href, true);
}

// Tocar numa notificação abre o sistema em /?abrir=<item>&dia=<data>
function openFromUrl(href, clean = false) {
  const u = new URL(href, location.origin);
  const id = u.searchParams.get('abrir');
  if (!id) return;
  if (clean) history.replaceState(null, '', location.pathname);
  for (const d of $$('dialog[open]')) d.close();
  if (itemById(id)) openEdit(id, u.searchParams.get('dia'));
  else toast('Esse item não existe mais ou não está compartilhado com você.');
}
navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data?.type === 'abrir' && S.me) openFromUrl(e.data.url);
});

async function boot() {
  try {
    const r = await api('GET', '/api/session');
    await enter(r, { send: !r.codePending });
  } catch (e) {
    if (e.status === 401) showAuth(!!e.data?.setup);
    else showBoot('Não foi possível falar com o servidor. Ele está ligado?', true);
  }
}

/* =========================================================
 *  Novidades: quando outra pessoa muda algo, recarrega
 * ======================================================= */
let refreshTimer = null;
let pendingRefresh = false;
const typingNotes = () => !!document.activeElement?.matches?.('.note-text, .task-notes');

function onChange() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    if (typingNotes()) { pendingRefresh = true; return; }   // não atrapalha quem está escrevendo
    await A.refresh();
    refreshActivityIfOpen();
    renderFriends();
  }, 150);
}

function onStatus(ok) {
  const was = online;
  online = ok;
  const c = $('#conn');
  c.classList.toggle('off', !ok);
  c.title = ok ? 'Conectado ao servidor' : 'Sem conexão com o servidor. Tentando de novo…';
  if (ok && !was) A.refresh();
}

document.addEventListener('focusout', e => {
  if (!e.target.matches?.('.note-text, .task-notes')) return;
  // Anotação solta nova que ficou vazia: descarta
  const noteEl = e.target.closest('[data-note]');
  if (noteEl) {
    setTimeout(() => {
      const n = S.notes.find(x => x.id === noteEl.dataset.note);
      if (n && n._local && !n.text.trim() && !noteEl.contains(document.activeElement)) {
        S.notes = S.notes.filter(x => x !== n);
        render();
      }
    }, 250);
  }
  if (pendingRefresh) {
    pendingRefresh = false;
    setTimeout(() => { if (typingNotes()) pendingRefresh = true; else A.refresh(); }, 300);
  }
});

let lastDay = todayS();
function tick() {
  const d = todayS();
  if (d !== lastDay) { lastDay = d; render(); return; }
  if (S.ui.view === 'agenda') updateNowLine();
  if (S.ui.view === 'lista') render();   // reuniões que acabaram ficam apagadas
}

/* =========================================================
 *  Entrada rápida
 * ======================================================= */
function setSeg(container, attr, value) {
  $$('button', container).forEach(b => {
    const on = b.dataset[attr] === value;
    b.classList.toggle('sel', on);
    b.setAttribute('aria-checked', on);
  });
}

function syncQuick() {
  setSeg($('#qKind'), 'k', S.ui.qKind);
  setSeg($('#qPrio'), 'p', S.ui.qPrio);
  $('#qPrio').hidden = S.ui.qKind === 'reuniao';
}

function quickFields() {
  const p = parseQuick(qText.value, { users: quickPeople() });
  const kind = p.kind || S.ui.qKind;
  const date = p.date || qDate.value || null;
  const start = p.start || qTime.value || null;
  let end = p.end;
  if (kind === 'reuniao' && start && !end) end = fromMin(Math.min(toMin(start) + 60, 1439));
  return {
    kind, title: p.title, date, start, end, prio: p.prio || S.ui.qPrio,
    tags: p.tags, assignees: p.people, members: p.people, remind: kind === 'reuniao' ? 10 : null,
  };
}

function resetQuick() {
  qText.value = '';
  qPreview.innerHTML = '';
  qTime.value = '';
  S.ui.qPrio = 'media';
  syncQuick();
  qDate.value = S.ui.view === 'agenda' ? S.ui.selDay : '';
}

function updatePreview() {
  if (!qText.value.trim()) { qPreview.innerHTML = ''; return; }
  const p = parseQuick(qText.value, { users: quickPeople() });
  const parts = [];
  if (p.kind) parts.push('<span class="tag-p">Reunião</span>');
  if (p.date) parts.push(`<span class="tag-p">${ICON.cal}${esc(fmtDate(p.date))}</span>`);
  if (p.start) parts.push(`<span class="tag-p">${ICON.clock}${esc(p.end ? `${p.start}–${p.end}` : p.start)}</span>`);
  if (p.prio) parts.push(`<span class="tag-p">Prioridade ${PRIO_LABEL[p.prio]}</span>`);
  for (const t of p.tags) parts.push(`<span class="tag-p">#${esc(t)}</span>`);
  for (const id of p.people) parts.push(`<span class="tag-p">@${esc(S.users.find(u => u.id === id)?.name.split(/\s+/)[0] || '')}</span>`);
  qPreview.innerHTML = parts.length ? `Detectado: ${parts.join('')}` : '';
}

qText.addEventListener('input', updatePreview);
$('#qKind').addEventListener('click', e => {
  const b = e.target.closest('button[data-k]');
  if (!b) return;
  S.ui.qKind = b.dataset.k;
  syncQuick();
});
$('#qPrio').addEventListener('click', e => {
  const b = e.target.closest('button[data-p]');
  if (!b) return;
  S.ui.qPrio = b.dataset.p;
  syncQuick();
});

$('#quickForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (!qText.value.trim()) return;
  const f = quickFields();
  if (f.date && S.ui.view === 'agenda') {
    S.ui.selDay = f.date;
    S.ui.calMonth = f.date.slice(0, 8) + '01';
  }
  resetQuick();
  qText.focus();
  const it = await A.createItem({ id: uid(), ...f });
  if (it) toast(`${isMeeting(it) ? 'Reunião adicionada' : 'Adicionada'}${it.date ? ` · ${fmtDate(it.date)}${it.start ? ` ${it.start}` : ''}` : ''}`);
});

$('#qMore').addEventListener('click', () => {
  const f = qText.value.trim()
    ? quickFields()
    : { kind: S.ui.qKind, date: qDate.value || null, start: qTime.value || null, prio: S.ui.qPrio };
  openNew(f, { onCreated: resetQuick });
});

/* =========================================================
 *  Abas e filtros
 * ======================================================= */
function switchView(v) {
  S.ui.view = v;
  localStorage.setItem('demandas.view', v);
  if (v === 'agenda' && !qDate.value) qDate.value = S.ui.selDay;
  if (v !== 'agenda' && qDate.value === S.ui.selDay) qDate.value = '';
  render();
}
$$('.tab').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

$('#search').addEventListener('input', e => { S.filters.q = e.target.value; render(); });
$('#prioFilter').addEventListener('click', e => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  S.filters.prio = b.dataset.f;
  $$('#prioFilter button').forEach(x => x.classList.toggle('sel', x === b));
  render();
});
$('#fPeople').addEventListener('change', e => { S.filters.people = e.target.value; render(); });
$('#fTag').addEventListener('change', e => { S.filters.tag = e.target.value; render(); });
$('#fKind').addEventListener('change', e => { S.filters.kind = e.target.value; render(); });

$('#nSearch').addEventListener('input', e => { S.ui.noteSearch = e.target.value; render(); });
$('#notesFilter').addEventListener('click', e => {
  const b = e.target.closest('button[data-nf]');
  if (!b) return;
  S.ui.notesOnlyWith = b.dataset.nf === 'com';
  $$('#notesFilter button').forEach(x => x.classList.toggle('sel', x === b));
  render();
});

/* =========================================================
 *  Agenda
 * ======================================================= */
function selectDay(ds) {
  S.ui.selDay = ds;
  S.ui.calMonth = ds.slice(0, 8) + '01';
  qDate.value = ds;
  render();
}

function setCalMode(m) {
  S.ui.calMode = m;
  localStorage.setItem('demandas.calmode', m);
  S.ui.calMonth = S.ui.selDay.slice(0, 8) + '01';
  render();
}

function nav(dir) {
  const m = S.ui.calMode;
  if (m === 'mes') {
    const [y, mo] = S.ui.calMonth.split('-').map(Number);
    const d = new Date(y, mo - 1 + dir, 1);
    S.ui.calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`;
  } else {
    S.ui.selDay = addDays(S.ui.selDay, dir * (m === 'semana' ? 7 : 1));
    S.ui.calMonth = S.ui.selDay.slice(0, 8) + '01';
    qDate.value = S.ui.selDay;
  }
  render();
}

$('#calPrev').addEventListener('click', () => nav(-1));
$('#calNext').addEventListener('click', () => nav(1));
$('#calToday').addEventListener('click', () => selectDay(todayS()));
$('#calMode').addEventListener('click', e => {
  const b = e.target.closest('button[data-m]');
  if (b) setCalMode(b.dataset.m);
});

// Clique num horário vazio da semana/dia: nova reunião naquele horário
function newAtSlot(col, e) {
  const y = e.clientY - col.getBoundingClientRect().top;
  const m = Math.max(0, Math.min(23 * 60 + 30, Math.floor((y / HOUR_H) * 2) * 30));
  openNew({ kind: 'reuniao', date: col.dataset.date, start: fromMin(m), end: fromMin(Math.min(m + 60, 1439)), remind: 10 });
}

/* =========================================================
 *  Cliques (delegação)
 * ======================================================= */
document.addEventListener('click', e => {
  if (e.target.closest('a[href], dialog')) return;
  const el = e.target.closest('[data-act], [data-nact]');
  if (!el) {
    const col = e.target.closest('.wk-col');
    if (col) newAtSlot(col, e);
    return;
  }

  if (el.dataset.nact) {
    const noteId = el.closest('[data-note]')?.dataset.note;
    if (el.dataset.nact === 'del') A.deleteNote(noteId);
    if (el.dataset.nact === 'new-loose') {
      const n = A.createLooseNote();
      render();
      const ta = $(`#looseList [data-note="${n.id}"] .note-text`);
      if (ta) { ta.focus(); ta.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    }
    return;
  }

  const id = el.closest('[data-id]')?.dataset.id;
  const occ = el.closest('[data-occ]')?.dataset.occ || null;
  switch (el.dataset.act) {
    case 'toggle': A.toggleDone(id); break;
    case 'cycle': {
      const it = itemById(id);
      if (!it) break;
      const next = PRIO_CYCLE[it.prio];
      A.patchItem(id, { prio: next }).then(r => {
        // Com lembrete diário perto do prazo, a prioridade que aparece pode continuar maior que a definida
        const cur = r && itemById(id);
        if (cur && prioOf(cur) !== next) toast(`Prioridade definida: ${PRIO_LABEL[next]}. Aparece como ${PRIO_LABEL[prioOf(cur)]} porque o prazo está perto.`);
      });
      break;
    }
    case 'edit': openEdit(id, occ); break;
    case 'toggle-done': S.ui.showDone = !S.ui.showDone; render(); break;
    case 'toggle-done-notes': S.ui.showDoneNotes = !S.ui.showDoneNotes; render(); break;
    case 'clear-done':
      // Só as minhas: as compartilhadas comigo só quem criou exclui
      A.clearDone(S.items.filter(it => !isMeeting(it) && isDone(it) && isOwner(it) && passesFilter(it)).map(it => it.id));
      break;
    case 'day': selectDay(el.dataset.date); break;
    case 'goday': S.ui.selDay = el.dataset.date; setCalMode('dia'); break;
    case 'new-at':
      openNew({ kind: S.ui.qKind, date: el.dataset.date, remind: S.ui.qKind === 'reuniao' ? 10 : null });
      break;
  }
});

/* =========================================================
 *  Anotações (salvam sozinhas)
 * ======================================================= */
document.addEventListener('input', e => {
  if (e.target.matches('.task-notes')) {
    A.queueItemNotes(e.target.closest('[data-id]').dataset.id, e.target.value);
    autosize(e.target);
  } else if (e.target.matches('.note-text')) {
    A.queueNote(e.target.closest('[data-note]').dataset.note, e.target.value);
    autosize(e.target);
  }
});

document.addEventListener('change', e => {
  if (e.target.matches('[data-nact="link"]') && e.target.value) {
    A.linkNote(e.target.closest('[data-note]').dataset.note, e.target.value);
  }
});

window.addEventListener('pagehide', A.flushAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) A.flushAll(); });

/* =========================================================
 *  Arrastar e soltar: dia (mês), horário (semana/dia) e status (quadro)
 * ======================================================= */
let drag = null;
const dropTarget = el => el?.closest?.('.cal-cell, .wk-col, .wk-ad, .col');

document.addEventListener('dragstart', e => {
  const el = e.target.closest?.('[draggable="true"][data-id]');
  if (!el) return;
  const grab = el.classList.contains('ev') ? Math.floor(((e.clientY - el.getBoundingClientRect().top) / HOUR_H) * 60) : 0;
  drag = { id: el.dataset.id, grab };
  e.dataTransfer.setData('text/plain', el.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
  el.classList.add('dragging');
});

document.addEventListener('dragend', e => {
  e.target.classList?.remove('dragging');
  $$('.drop').forEach(x => x.classList.remove('drop'));
  drag = null;
});

document.addEventListener('dragover', e => {
  if (!drag) return;
  const t = dropTarget(e.target);
  if (!t) return;
  e.preventDefault();
  if (!t.classList.contains('drop')) {
    $$('.drop').forEach(x => x.classList.remove('drop'));
    t.classList.add('drop');
  }
});

document.addEventListener('drop', e => {
  if (!drag) return;
  const t = dropTarget(e.target);
  if (!t) return;
  e.preventDefault();
  t.classList.remove('drop');
  const it = itemById(drag.id);
  const grab = drag.grab;
  drag = null;
  if (!it) return;

  if (t.classList.contains('col')) { A.setStatus(it.id, t.dataset.status); return; }
  const date = t.dataset.date;
  if (t.classList.contains('cal-cell')) {
    if (it.date !== date) A.moveItem(it.id, { date }, `Movida para ${fmtDate(date)}`);
    return;
  }
  if (t.classList.contains('wk-ad')) {
    if (it.date !== date || it.start) A.moveItem(it.id, { date, start: null, end: null }, `Movida para ${fmtDate(date)}, sem horário`);
    return;
  }
  // Coluna de horários: o início é onde soltou (de 15 em 15 min), mantendo a duração
  const dur = it.start ? durationOf(it) : (isMeeting(it) ? 60 : 30);
  const y = e.clientY - t.getBoundingClientRect().top;
  let s = Math.round(((y / HOUR_H) * 60 - grab) / 15) * 15;
  s = Math.max(0, Math.min(1440 - Math.max(dur, 15), s));
  const patch = { date, start: fromMin(s), end: it.end || isMeeting(it) ? fromMin(Math.min(s + dur, 1439)) : null };
  if (it.date === date && it.start === patch.start) return;
  A.moveItem(it.id, patch, `Movida para ${fmtDate(date)} às ${patch.start}`);
});

/* =========================================================
 *  Menu da conta, backup e .ics
 * ======================================================= */
const menu = $('#menu');
function openMenu() {
  menu.hidden = false;
  $('#btnMenu').setAttribute('aria-expanded', 'true');
  $('button', menu)?.focus();
}
function closeMenu() {
  menu.hidden = true;
  $('#btnMenu').setAttribute('aria-expanded', 'false');
}
$('#btnMenu').addEventListener('click', e => {
  e.stopPropagation();
  if (menu.hidden) openMenu(); else closeMenu();
});
document.addEventListener('click', e => { if (!menu.hidden && !e.target.closest('.menu-wrap')) closeMenu(); });

function exportIcs() {
  const items = S.items.filter(it => it.date && (isMeeting(it) || !isDone(it)));
  if (!items.length) { toast('Nada com data para exportar.'); return; }
  download(`agenda-demandas-${todayS()}.ics`, toICS(items), 'text/calendar');
  toast(`${items.length} item(ns) exportado(s). Abra o arquivo no Google Agenda ou no Outlook.`);
}

menu.addEventListener('click', e => {
  const b = e.target.closest('[data-menu]');
  if (!b) return;
  closeMenu();
  switch (b.dataset.menu) {
    case 'ics': exportIcs(); break;
    case 'export': {
      const a = document.createElement('a');
      a.href = '/api/export';
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      break;
    }
    case 'friends': openFriends(); break;
    case 'account': openAccount(); break;
    case 'push': openPushDialog(); break;
    case 'logout': logout(); break;
  }
});

$('#fileImport').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  closeMenu();
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('Arquivo inválido. Use um backup exportado por este sistema.'); return; }
  const n = Array.isArray(data) ? data.length : (data.items || data.tasks || []).length;
  if (!confirm(`Restaurar ${n} item(ns) deste backup? Itens que já existem com o mesmo identificador serão substituídos pela versão do arquivo.`)) return;
  try {
    const r = await A.importData(data);
    toast(`Importado: ${r.items} item(ns), ${r.notes} anotação(ões)`);
  } catch (err) {
    toast(err.message);
  }
});

// Dados da versão anterior (que ficavam só no navegador), se este navegador ainda tiver
function checkLocalImport() {
  if (localStorage.getItem('demandas.importado.servidor')) return;
  const readJson = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
  const tasks = Array.isArray(readJson('demandas.v1')) ? readJson('demandas.v1') : [];
  const notes = Array.isArray(readJson('demandas.anotacoes.v1')) ? readJson('demandas.anotacoes.v1') : [];
  const oldText = readJson('demandas.notas.v1');
  if (typeof oldText === 'string' && oldText.trim()) notes.push({ text: oldText });
  if (!tasks.length && !notes.length) return;

  const box = document.createElement('div');
  box.className = 'banner card';
  box.innerHTML = `
    <div class="banner-text"><b>Este navegador tem dados da versão anterior</b>
      <span>${tasks.length} demanda(s) e ${notes.length} anotação(ões) que estavam salvas só aqui. Enviar para o servidor?</span></div>
    <button type="button" class="btn-primary sm" data-b="send">Enviar</button>
    <button type="button" class="btn-ghost sm" data-b="never">Não, obrigado</button>`;
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-b]');
    if (!b) return;
    if (b.dataset.b === 'never') {
      localStorage.setItem('demandas.importado.servidor', 'ignorado');
      box.remove();
      return;
    }
    b.disabled = true;
    try {
      const r = await A.importData({ tasks, notes });
      localStorage.setItem('demandas.importado.servidor', new Date().toISOString());
      box.remove();
      toast(`Enviado: ${r.items} demanda(s), ${r.notes} anotação(ões)`);
    } catch (err) {
      b.disabled = false;
      toast(err.message);
    }
  });
  $('#banners').appendChild(box);
}

/* =========================================================
 *  Lembretes (sino)
 * ======================================================= */
function updateBell() {
  const s = bellState();
  const b = $('#btnBell');
  b.classList.toggle('off', !s.on);
  b.title = s.label;
  b.setAttribute('aria-label', s.label);
  b.setAttribute('aria-pressed', String(s.on));
}
$('#btnBell').addEventListener('click', async () => {
  const on = await toggleReminders();
  updateBell();
  toast(on ? 'Lembretes ligados' : 'Lembretes desligados');
});

/* =========================================================
 *  Teclado
 * ======================================================= */
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !menu.hidden) { closeMenu(); $('#btnMenu').focus(); return; }
  if ($('dialog[open]')) return;
  const a = document.activeElement;
  if ((e.key === 'Enter' || e.key === ' ') && a?.matches?.('.cal-cell')) { e.preventDefault(); selectDay(a.dataset.date); return; }
  if (e.key === 'Enter' && a?.matches?.('.bcard, .late-list li')) { e.preventDefault(); openEdit(a.dataset.id); return; }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(a?.tagName);
  if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'n' || e.key === '/') && !$('#quickForm').hidden) {
    e.preventDefault();
    qText.focus();
  }
});

/* =========================================================
 *  Início
 * ======================================================= */
initDialog();
initFriends();
initPushDialog();
A.setNewRequestHandler(list => {
  const n = list[0].name.split(/\s+/)[0];
  toast(list.length > 1 ? `${list.length} pedidos de amizade novos` : `${n} quer ser seu amigo`, openFriends, 'Ver');
});
initDashboardEvents(p => { S.ui.dashPerson = p; render(); });
boot();
