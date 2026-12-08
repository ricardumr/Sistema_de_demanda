// Diálogo de criar/editar demanda ou reunião, pergunta "só esta / todas" e conta do usuário.
import { S, itemById, userById, isMeeting, conflictsFor, isFriend, quickPeople, sharedLabel } from './state.js';
import { $, $$, esc, toast, todayS, fmtDate, fmtShort, fmtTime, relTime, uid, download, norm, STATUS_LABEL, PRIO_LABEL, WD_LETTER } from './util.js';
import { addDays, diffDays, weekday, describeRule, toICS, toMin, fromMin } from './recur.js';
import { parseQuick } from './parse.js';
import { describeDaily } from './urgency.js';
import { api } from './api.js';
import {
  createItem, patchItem, deleteItem, leaveItem, detachOccurrence, cancelOccurrence, doneToast,
} from './actions.js';
import { render, avatarHTML } from './views.js';
import { openFriends } from './friends.js';

const dlg = $('#editDlg');
const form = $('#editForm');
let ed = null;          // estado do diálogo aberto
let lastStart = null;   // para manter a duração ao mudar o início

const REMIND_TIMED = [['', 'Sem lembrete'], ['0', 'Na hora'], ['5', '5 min antes'], ['10', '10 min antes'],
  ['15', '15 min antes'], ['30', '30 min antes'], ['60', '1 hora antes'], ['1440', '1 dia antes']];
const REMIND_DAY = [['', 'Sem lembrete'], ['0', 'No dia, às 9h'], ['1440', '1 dia antes, às 9h'], ['2880', '2 dias antes, às 9h']];
const WD_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const ATA = 'PAUTA\n- \n\nDECISÕES\n- \n\nENCAMINHAMENTOS\n- ';

const REMIND_DAILY = ['daily', 'Todo dia'];

/* ---------------- preencher / ler ---------------- */
// value: minutos antes, 'daily' (lembrete diário, só demanda) ou ''
function setRemindOptions(timed, value) {
  const list = (timed ? REMIND_TIMED : REMIND_DAY).slice();
  if (ed?.kind !== 'reuniao') list.splice(1, 0, REMIND_DAILY);
  let v = value == null || value === '' ? '' : String(value);
  if (v === 'daily' && ed?.kind === 'reuniao') v = '';
  if (v && !list.some(o => o[0] === v)) list.push([v, `${v} min antes`]);
  $('#eRemind').innerHTML = list.map(([val, label]) => `<option value="${val}">${label}</option>`).join('');
  $('#eRemind').value = v;
  syncRemindUI();
}

// Horário do lembrete diário e a explicação, com as datas, de como ele vai ficando mais insistente
function syncRemindUI() {
  if (!ed) return;
  const daily = $('#eRemind').value === 'daily';
  $('#eRemindAtField').hidden = !daily;
  $('#eRemindDesc').textContent = daily
    ? describeDaily({ date: $('#eDate').value || null, startDate: $('#eStartDate').value || null, remindAt: $('#eRemindAt').value || '09:00' })
    : '';
}

function ruleToPreset(r) {
  if (!r) return '';
  if (r.interval !== 1 || r.until || r.monthBy) return 'custom';
  if (r.freq === 'weekly') {
    if (!r.days) return 'weekly';
    return r.days.join() === '1,2,3,4,5' ? 'weekdays' : 'custom';
  }
  return r.freq;
}

function monthByOptions(date) {
  const d = date || todayS();
  const day = Number(d.slice(8)), wd = weekday(d), n = Math.ceil(day / 7);
  const masc = wd === 0 || wd === 6;
  const dim = new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0).getDate();
  const opts = [['', `No dia ${day}`]];
  if (n <= 4) opts.push(['nth', `${masc ? `No ${n}º` : `Na ${n}ª`} ${WD_LONG[wd]}`]);
  if (day + 7 > dim) opts.push(['last', `${masc ? 'No último' : 'Na última'} ${WD_LONG[wd]}`]);
  return opts;
}

function fillCustom(rule, date) {
  $('#rInterval').value = rule?.interval || 1;
  $('#rFreq').value = rule?.freq || 'weekly';
  $('#rUntil').value = rule?.until || '';
  const days = rule?.days?.length ? rule.days : [weekday(date || todayS())];
  $('#rDays').innerHTML = WD_LETTER.map((l, i) =>
    `<button type="button" data-wd="${i}" aria-pressed="${days.includes(i)}" aria-label="${WD_LONG[i]}">${l}</button>`).join('');
  const sel = $('#rMonthBy');
  sel.innerHTML = monthByOptions(date).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sel.value = rule?.monthBy && [...sel.options].some(o => o.value === rule.monthBy) ? rule.monthBy : '';
}

function readRule() {
  switch ($('#eRepeat').value) {
    case 'daily': return { freq: 'daily', interval: 1 };
    case 'weekdays': return { freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] };
    case 'weekly': return { freq: 'weekly', interval: 1 };
    case 'monthly': return { freq: 'monthly', interval: 1 };
    case 'yearly': return { freq: 'yearly', interval: 1 };
    case 'custom': {
      const freq = $('#rFreq').value;
      const iv = Math.min(99, Math.max(1, parseInt($('#rInterval').value, 10) || 1));
      const r = { freq, interval: iv };
      if (freq === 'weekly') {
        const days = $$('#rDays button[aria-pressed="true"]').map(b => Number(b.dataset.wd));
        if (days.length) r.days = days;
      }
      if (freq === 'monthly' && $('#rMonthBy').value) r.monthBy = $('#rMonthBy').value;
      if ($('#rUntil').value) r.until = $('#rUntil').value;
      return r;
    }
    default: return null;
  }
}

const parseTags = s => [...new Set(s.split(/[,\s]+/).map(t => t.trim().replace(/^#+/, '').toLowerCase()).filter(Boolean))];

function read() {
  const start = $('#eStart').value || null;
  const rv = $('#eRemind').value;
  const daily = rv === 'daily' && ed.kind === 'demanda';
  return {
    ...(ed.owner ? { members: [...ed.members].sort((a, b) => a - b) } : {}),
    kind: ed.kind,
    title: $('#eTitle').value.trim(),
    date: $('#eDate').value || null,
    startDate: ed.kind === 'demanda' ? $('#eStartDate').value || null : null,
    start,
    end: start ? $('#eEnd').value || null : null,
    status: $('#eStatus').value,
    prio: ed.prio,
    assignees: [...ed.people],
    requester: $('#eRequester').value.trim(),
    location: $('#eLocation').value.trim(),
    participants: $('#eParticipants').value.trim(),
    tags: parseTags($('#eTags').value),
    notes: $('#eNotes').value,
    checklist: ed.checklist.filter(c => c.text.trim()).map(c => ({ id: c.id, text: c.text.trim(), done: c.done })),
    recur: readRule(),
    remind: rv === '' || rv === 'daily' ? null : Number(rv),
    remindAt: daily ? $('#eRemindAt').value || '09:00' : null,
  };
}

function setKind(kind) {
  ed.kind = kind;
  const meeting = kind === 'reuniao';
  form.classList.toggle('is-reuniao', meeting);
  $$('#eKind button').forEach(b => { const on = b.dataset.k === kind; b.classList.toggle('sel', on); b.setAttribute('aria-checked', on); });
  $('#eDateLabel').textContent = meeting ? 'Data' : 'Data de fim (prazo)';
  $('#eStartLabel').textContent = meeting ? 'Início' : 'Hora início';
  $('#eEndLabel').textContent = meeting ? 'Fim' : 'Hora fim';
  $('#ePeopleLabel').textContent = meeting ? 'Quem da equipe participa' : 'Responsáveis';
  $('#eNotesLabel').textContent = meeting ? 'Ata / anotações' : 'Anotações';
  $('#eNotes').placeholder = meeting ? 'Use “Modelo de ata” para começar: pauta, decisões e encaminhamentos.' : 'Detalhes, contatos, links…';
}

function setPrio(p) {
  ed.prio = p;
  $$('#ePrio button').forEach(b => { const on = b.dataset.p === p; b.classList.toggle('sel', on); b.setAttribute('aria-checked', on); });
}

const personChip = (u, on, attr) =>
  `<button type="button" class="person${on ? ' on' : ''}" ${attr}="${u.id}" aria-pressed="${on}">${avatarHTML(u.id)}<span>${esc(u.id === S.me.id ? `${u.name.split(/\s+/)[0]} (eu)` : u.name)}</span></button>`;

// Responsáveis: só quem vê o item (quem criou + com quem está compartilhado)
function renderPeople() {
  const list = S.users.filter(u => ed.members.has(u.id));
  $('#ePeople').innerHTML = list.map(u => personChip(u, ed.people.has(u.id), 'data-uid')).join('');
}

// Compartilhar com: quem criou escolhe entre os amigos; quem recebeu só vê com quem está
function renderShare() {
  const hint = $('#eShareHint');
  if (!ed.owner) {
    const it = itemById(ed.id);
    $('#eShare').innerHTML = '';
    hint.textContent = `${it ? sharedLabel(it) : ''}. Só quem criou muda com quem está compartilhada.`;
    return;
  }
  // Amigos, mais quem já está no item e deixou de ser amigo (para poder tirar)
  const list = S.users.filter(u => u.id !== S.me.id && (isFriend(u.id) || ed.members.has(u.id)));
  $('#eShare').innerHTML = list.map(u => personChip(u, ed.members.has(u.id), 'data-share')).join('');
  hint.innerHTML = !list.length
    ? 'Para compartilhar, adicione amigos no menu (sua bolinha, no canto de cima) › <button type="button" class="btn-link sm" data-open-friends>Amigos</button>.'
    : ed.members.size > 1 ? 'Aparece para você e para quem estiver marcado. Todos podem editar e comentar.' : 'Só você vê. Marque um amigo para aparecer para ele também.';
}

function renderChecklist() {
  $('#eChecklist').innerHTML = ed.checklist.map(c => `
    <li data-cid="${esc(c.id)}"${c.done ? ' class="done"' : ''}>
      <input type="checkbox" name="check-done"${c.done ? ' checked' : ''} aria-label="Feito">
      <input class="ci-text" name="check-text" value="${esc(c.text)}" aria-label="Item do checklist" maxlength="300">
      <button type="button" class="icon-btn sm danger" data-cdel aria-label="Remover item">×</button>
    </li>`).join('');
}

function syncRepeatUI() {
  const preset = $('#eRepeat').value;
  const custom = preset === 'custom';
  $('#eRecurCustom').hidden = !custom;
  const freq = $('#rFreq').value;
  $('#rDaysField').hidden = !custom || freq !== 'weekly';
  $('#rMonthByField').hidden = !custom || freq !== 'monthly';
  const rule = readRule();
  const date = $('#eDate').value;
  $('#eRecurDesc').textContent = rule ? (date ? describeRule(rule, date) : 'Escolha a data de início para repetir.') : '';
}

function updateConflict() {
  if (!ed) return;
  const f = read();
  const list = conflictsFor(f, f.date, ed.id ? [ed.id] : []);
  const el = $('#eConflict');
  el.hidden = !list.length;
  if (list.length) {
    el.textContent = `⚠ No mesmo horário: ${list.slice(0, 3).map(it => `${it.title} (${fmtTime(it.start, it.end || fromMin(Math.min(toMin(it.start) + 60, 1439)))})`).join(', ')}${list.length > 3 ? ` e mais ${list.length - 3}` : ''}`;
  }
}

function fill(v, meta) {
  const owner = !meta.id || !v.createdBy || v.createdBy === S.me.id;
  const members = new Set([S.me.id, ...(v.members || [])]);
  if (!meta.id) for (const id of [...members]) if (id !== S.me.id && !isFriend(id)) members.delete(id);
  ed = {
    id: meta.id, occ: meta.occ, onCreated: meta.onCreated, owner, members,
    kind: v.kind, prio: v.prio, people: new Set(v.assignees.filter(id => members.has(id))), checklist: structuredClone(v.checklist || []),
  };
  $('#eHeading').textContent = meta.id ? 'Editar' : 'Novo item';
  $('#eTitle').value = v.title || '';
  $('#eDate').value = v.date || '';
  $('#eStartDate').value = v.startDate || '';
  $('#eRemindAt').value = v.remindAt || '09:00';
  $('#eStart').value = v.start || '';
  $('#eEnd').value = v.end || '';
  lastStart = v.start || null;
  $('#eStatus').value = v.status || 'afazer';
  $('#eRequester').value = v.requester || '';
  $('#eLocation').value = v.location || '';
  $('#eParticipants').value = v.participants || '';
  $('#eTags').value = (v.tags || []).join(', ');
  $('#eNotes').value = v.notes || '';
  $('#eCheckNew').value = '';
  setRemindOptions(!!v.start, v.remindAt && v.kind !== 'reuniao' ? 'daily' : v.remind);
  $('#eRepeat').value = ruleToPreset(v.recur);
  fillCustom(v.recur, v.date);
  setKind(v.kind);
  setPrio(v.prio || 'media');
  renderShare();
  renderPeople();
  renderChecklist();

  const occEl = $('#eOcc');
  occEl.hidden = !meta.occ;
  if (meta.occ) {
    const it = itemById(meta.id);
    occEl.textContent = `Reunião de ${fmtShort(meta.occ)} · ${describeRule(it.recur, it.date)}. Ao salvar, você escolhe se vale só para esta ou para todas.`;
  }
  const series = meta.id ? itemById(meta.id)?.seriesId : null;
  if (!meta.occ && series && itemById(series)) {
    occEl.hidden = false;
    occEl.textContent = 'Esta reunião foi separada de uma série que se repete; mudanças aqui não afetam as outras datas.';
  }
  $('#eDelete').hidden = !meta.id;
  $('#eDelete').textContent = owner ? 'Excluir' : 'Sair';
  $('#eDelete').title = owner ? '' : 'Deixa de aparecer para você; continua para quem compartilhou';
  $('#eIcs').hidden = !meta.id;
  $('#eActivityWrap').hidden = !meta.id;
  $('#eActivity').innerHTML = '';
  $('#eComment').value = '';
  syncRepeatUI();
  updateConflict();
  ed.snapshot = JSON.stringify(read());
}

const isDirty = () => ed && JSON.stringify(read()) !== ed.snapshot;

/* ---------------- abrir / fechar ---------------- */
export function openNew(preset = {}, { onCreated } = {}) {
  const kind = preset.kind || 'demanda';
  fill({
    kind, title: '', date: null, start: null, end: null, prio: 'media', status: 'afazer', assignees: [],
    requester: '', location: '', participants: '', tags: [], notes: '', checklist: [], recur: null,
    remind: kind === 'reuniao' ? 10 : null, ...preset,
  }, { id: null, occ: null, onCreated });
  dlg.showModal();
  $('#eTitle').focus();
}

export function openEdit(id, occ) {
  const it = itemById(id);
  if (!it) return;
  const useOcc = isMeeting(it) && it.recur && occ ? occ : null;
  fill({ ...it, date: useOcc || it.date }, { id, occ: useOcc });
  dlg.showModal();
  $('#eTitle').focus();
  loadActivity(id);
}

function close() {
  if (dlg.open) dlg.close();
  ed = null;
}

export const editingId = () => (dlg.open && ed ? ed.id : null);

/* ---------------- "só esta / todas" ---------------- */
function askScope(title, text) {
  const d = $('#scopeDlg');
  $('#scopeTitle').textContent = title;
  $('#scopeText').textContent = text;
  d.returnValue = '';
  d.showModal();
  return new Promise(resolve => d.addEventListener('close', () => resolve(d.returnValue || 'cancel'), { once: true }));
}

/* ---------------- salvar / excluir ---------------- */
function diffFields(it, f, occ) {
  const out = {};
  for (const k of Object.keys(f)) {
    const cur = k === 'date' && occ ? occ : k === 'members' ? [...it.members].sort((a, b) => a - b) : it[k];
    if (JSON.stringify(cur ?? null) !== JSON.stringify(f[k] ?? null)) out[k] = f[k];
  }
  return out;
}

async function save() {
  const f = read();
  if (!f.title) { $('#eTitle').focus(); toast('Escreva o título.'); return; }
  if (f.recur && !f.date) { $('#eDate').focus(); toast(`Para repetir, escolha ${isMeeting(f) ? 'a data' : 'o prazo'}.`); return; }
  if ((f.startDate || f.remindAt) && !f.date) {
    $('#eDate').focus();
    toast(f.startDate ? 'Escolha também a data de fim (prazo).' : 'Para o lembrete diário, escolha a data de fim (prazo).');
    return;
  }
  if (f.startDate && f.startDate > f.date) { $('#eStartDate').focus(); toast('A data de início precisa ser antes do prazo.'); return; }

  if (!ed.id) {
    const onCreated = ed.onCreated;
    close();
    const it = await createItem({ id: uid(), ...f });
    if (it) {
      toast(`${isMeeting(it) ? 'Reunião criada' : 'Demanda criada'}${it.date ? ` · ${fmtDate(it.date)}` : ''}`);
      onCreated?.(it);
    }
    return;
  }

  const it = itemById(ed.id);
  if (!it) { close(); toast('Este item foi excluído por outra pessoa.'); return; }
  const changed = diffFields(it, f, ed.occ);
  if (!Object.keys(changed).length) { close(); return; }

  if (ed.occ && it.recur && isMeeting(it)) {
    const scope = await askScope('Alterar reunião que se repete', 'A mudança vale só para esta data ou para todas as ocorrências?');
    if (scope === 'cancel') return;
    if (scope === 'one') {
      const occ = ed.occ;
      close();
      if (await detachOccurrence(it.id, occ, f)) toast(`Alterada só a reunião de ${fmtShort(occ)}`);
      return;
    }
    // Todas: se a data mudou, desloca a série inteira na mesma quantidade de dias
    if ('date' in changed) changed.date = f.date ? addDays(it.date, diffDays(f.date, ed.occ)) : null;
  }
  close();
  const r = await patchItem(it.id, changed);
  if (r && changed.status === 'concluida') doneToast(it.id, r);
}

async function remove() {
  const it = itemById(ed.id);
  if (!it) { close(); return; }
  if (!ed.owner) {
    if (!confirm(`Sair de “${it.title}”? Ela deixa de aparecer para você, mas continua para quem compartilhou.`)) return;
    close();
    await leaveItem(it.id);
    return;
  }
  if (ed.occ && it.recur && isMeeting(it)) {
    const scope = await askScope('Excluir reunião que se repete', 'Cancelar só esta data ou excluir a série inteira?');
    if (scope === 'cancel') return;
    const occ = ed.occ;
    close();
    if (scope === 'one') await cancelOccurrence(it.id, occ);
    else await deleteItem(it.id);
    return;
  }
  close();
  await deleteItem(it.id);
}

/* ---------------- ata: encaminhamentos viram demandas ---------------- */
async function createFromMinutes() {
  const ta = $('#eNotes');
  const lines = ta.value.split('\n');
  const start = lines.findIndex(l => norm(l).replace(/[:\s]+$/, '') === 'encaminhamentos');
  if (start < 0) {
    toast('Escreva os encaminhamentos embaixo de uma linha “ENCAMINHAMENTOS”, um por linha começando com “-”.');
    return;
  }
  const f = read();
  const occ = ed.occ || f.date;
  let created = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const m = line.match(/^\s*[-*•]\s*(?:\[\s?\]\s*)?(.*)$/);
    if (!m) break;                                   // chegou em outro título
    const text = m[1].trim();
    if (!text || text.startsWith('✔')) continue;     // vazio ou já criado
    const p = parseQuick(text, { users: quickPeople() });
    // Compartilha com os amigos que estão na reunião e com quem foi citado com @
    const members = [...new Set([...ed.members, ...p.people])].filter(isFriend);
    const it = await createItem({
      id: uid(), kind: 'demanda', title: p.title, date: p.date, start: p.start, end: p.end, members,
      prio: p.prio || 'media', tags: [...new Set([...p.tags, ...f.tags])], assignees: p.people,
      requester: `Reunião “${f.title}”${occ ? ` de ${fmtShort(occ)}` : ''}`,
    });
    if (!it) break;
    lines[i] = line.slice(0, line.length - m[1].length) + `✔ ${m[1]}`;
    created++;
  }
  ta.value = lines.join('\n');
  if (!created) { toast('Nenhum encaminhamento novo para criar.'); return; }
  toast(`${created} demanda(s) criada(s) a partir da ata`);
  // Reunião avulsa já salva: grava a marcação ✔ na hora para não duplicar depois
  const cur = ed.id && itemById(ed.id);
  if (cur && !cur.recur) {
    await patchItem(cur.id, { notes: ta.value }, { quiet: true });
    ed.snapshot = JSON.stringify({ ...JSON.parse(ed.snapshot), notes: ta.value });
  }
}

/* ---------------- atividade (histórico + comentários) ---------------- */
const who = id => { const u = userById(id); return !u ? 'Alguém' : u.id === S.me.id ? 'Você' : u.name.split(/\s+/)[0]; };
const names = ids => ids.map(id => userById(id)?.name.split(/\s+/)[0]).filter(Boolean).join(', ');
const REMIND_LABEL = Object.fromEntries([...REMIND_TIMED, ...REMIND_DAY].filter(o => o[0]));

function describeChange(k, a, b, it) {
  switch (k) {
    case 'title': return `renomeou para “${b}”`;
    case 'date': return b ? `mudou ${it && !isMeeting(it) ? 'o prazo' : 'a data'} para ${fmtShort(b)}` : 'tirou a data';
    case 'startDate': return b ? `mudou a data de início para ${fmtShort(b)}` : 'tirou a data de início';
    case 'remindAt': return b ? `lembrete: todo dia às ${b}, até o prazo` : 'tirou o lembrete diário';
    case 'start': return b ? `mudou o início para ${b}` : 'tirou o horário';
    case 'end': return b ? `mudou o fim para ${b}` : 'tirou o horário de fim';
    case 'status': return `mudou o status para ${STATUS_LABEL[b] || b}`;
    case 'prio': return `mudou a prioridade para ${PRIO_LABEL[b] || b}`;
    case 'assignees': return b.length ? `definiu: ${names(b)}` : 'tirou as pessoas';
    case 'kind': return `transformou em ${b === 'reuniao' ? 'reunião' : 'demanda'}`;
    case 'location': return b ? `mudou o local para “${b}”` : 'tirou o local';
    case 'requester': return b ? `mudou o solicitante para “${b}”` : 'tirou o solicitante';
    case 'participants': return 'mudou os participantes';
    case 'tags': return b.length ? `mudou as etiquetas: ${b.map(t => '#' + t).join(' ')}` : 'tirou as etiquetas';
    case 'recur': return b ? `mudou a repetição: ${describeRule(b, it?.date || todayS()).toLowerCase()}` : 'parou de repetir';
    case 'remind': return b == null ? 'tirou o lembrete' : `lembrete: ${(REMIND_LABEL[String(b)] || `${b} min antes`).toLowerCase()}`;
    default: return `mudou ${k}`;
  }
}

function describeHistory(h, it) {
  switch (h.action) {
    case 'create': return 'criou';
    case 'done': return h.detail?.date && it?.recur ? `concluiu a de ${fmtShort(h.detail.date)}` : 'concluiu';
    case 'reopen': return 'reabriu';
    case 'delete': return 'excluiu';
    case 'restore': return 'restaurou';
    case 'notes': return 'editou as anotações';
    case 'checklist': return 'atualizou o checklist';
    case 'skip': return `cancelou a ocorrência de ${fmtShort(h.detail.date)}`;
    case 'leave': return 'saiu (não vê mais)';
    case 'share': {
      const parts = [];
      if (h.detail?.added?.length) parts.push(`compartilhou com ${names(h.detail.added) || 'mais alguém'}`);
      if (h.detail?.removed?.length) parts.push(`deixou de compartilhar com ${names(h.detail.removed) || 'alguém'}`);
      return parts.join('; ') || 'mudou o compartilhamento';
    }
    case 'update': return Object.entries(h.detail || {})
      // trocou "X min antes" por "todo dia" (ou o contrário): uma frase só
      .filter(([k]) => !(k === 'remind' && h.detail.remindAt?.[1]) && !(k === 'remindAt' && h.detail.remind?.[1] != null))
      .map(([k, [a, b]]) => describeChange(k, a, b, it)).join('; ');
    default: return h.action;
  }
}

function renderActivity({ comments, history }) {
  const it = itemById(ed.id);
  const rows = [...history.map(h => ({ ...h, type: 'h' })), ...comments.map(c => ({ ...c, type: 'c' }))].sort((a, b) => a.at - b.at || a.id - b.id);
  const el = $('#eActivity');
  el.innerHTML = rows.length ? rows.map(r => (r.type === 'c' ? `
    <div class="act c">
      ${avatarHTML(r.userId, 'sm')}
      <div class="bubble">
        <div class="bubble-head"><b>${esc(who(r.userId))}</b><time>${esc(relTime(r.at))}</time>
          ${r.userId === S.me.id ? `<button type="button" class="btn-link sm" data-del-comment="${r.id}">apagar</button>` : ''}</div>
        <div class="bubble-text">${esc(r.text)}</div>
      </div>
    </div>` : `
    <div class="act h"><span class="act-dot"></span><span><b>${esc(who(r.userId))}</b> ${esc(describeHistory(r, it))}</span><time>${esc(relTime(r.at))}</time></div>`)).join('')
    : '<p class="muted small">Sem atividade ainda.</p>';
  el.scrollTop = el.scrollHeight;
}

async function loadActivity(id) {
  try {
    const a = await api('GET', `/api/items/${encodeURIComponent(id)}/activity`);
    if (ed?.id === id) renderActivity(a);
  } catch (e) {
    if (ed?.id === id) $('#eActivity').innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
  }
}
export function refreshActivityIfOpen() { if (dlg.open && ed?.id) loadActivity(ed.id); }

async function sendComment() {
  const ta = $('#eComment');
  const text = ta.value.trim();
  if (!text || !ed?.id) return;
  const id = ed.id;
  ta.disabled = true;
  try {
    await api('POST', `/api/items/${encodeURIComponent(id)}/comments`, { text });
    ta.value = '';
    loadActivity(id);
  } catch (e) {
    toast(e.message);
  } finally {
    ta.disabled = false;
    ta.focus();
  }
}

/* ---------------- eventos do diálogo ---------------- */
export function initDialog() {
  form.addEventListener('submit', e => { e.preventDefault(); save(); });
  $$('[data-dlg-close]', dlg).forEach(b => b.addEventListener('click', () => close()));
  dlg.addEventListener('cancel', e => {
    if (isDirty() && !confirm('Descartar as alterações?')) e.preventDefault();
    else ed = null;
  });
  dlg.addEventListener('click', e => { if (e.target === dlg && !isDirty()) close(); });

  $('#eKind').addEventListener('click', e => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    setKind(b.dataset.k);
    if (b.dataset.k === 'reuniao' && $('#eStart').value && !$('#eEnd').value) {
      $('#eEnd').value = fromMin(Math.min(toMin($('#eStart').value) + 60, 1439));
    }
    setRemindOptions(!!$('#eStart').value, $('#eRemind').value);   // lembrete diário é só de demanda
    updateConflict();
  });
  $('#ePrio').addEventListener('click', e => { const b = e.target.closest('button[data-p]'); if (b) setPrio(b.dataset.p); });
  $('#eShare').addEventListener('click', e => {
    const b = e.target.closest('[data-share]');
    if (!b || !ed?.owner) return;
    const id = Number(b.dataset.share);
    if (ed.members.has(id)) { ed.members.delete(id); ed.people.delete(id); } else ed.members.add(id);
    renderShare();
    renderPeople();
  });
  $('#eShareHint').addEventListener('click', e => {
    if (e.target.closest('[data-open-friends]')) openFriends();
  });
  // Voltando da janela de amigos: um amigo novo já aparece para compartilhar
  $('#friendsDlg').addEventListener('close', () => { if (ed && dlg.open) { renderShare(); renderPeople(); } });
  $('#ePeople').addEventListener('click', e => {
    const b = e.target.closest('[data-uid]');
    if (!b) return;
    const id = Number(b.dataset.uid);
    if (ed.people.has(id)) ed.people.delete(id); else ed.people.add(id);
    renderPeople();
    updateConflict();
  });

  $('#eStart').addEventListener('change', () => {
    const s = $('#eStart').value;
    const e = $('#eEnd').value;
    if (s) {
      if (!e && ed.kind === 'reuniao') $('#eEnd').value = fromMin(Math.min(toMin(s) + 60, 1439));
      else if (e && lastStart) {
        const dur = toMin(e) - toMin(lastStart);
        if (dur > 0) $('#eEnd').value = fromMin(Math.min(toMin(s) + dur, 1439));
      }
    }
    lastStart = s || null;
    setRemindOptions(!!s, $('#eRemind').value);
    updateConflict();
  });
  $('#eEnd').addEventListener('change', updateConflict);
  $('#eDate').addEventListener('change', () => {
    const rule = readRule();
    fillCustom($('#eRepeat').value === 'custom' ? rule : null, $('#eDate').value);
    syncRepeatUI();
    syncRemindUI();
    updateConflict();
  });
  // Com data de início, a ideia é ser lembrado todo dia até o prazo: já sugere o lembrete diário
  $('#eStartDate').addEventListener('change', () => {
    if ($('#eStartDate').value && $('#eRemind').value === '' && ed.kind === 'demanda') $('#eRemind').value = 'daily';
    syncRemindUI();
  });
  $('#eRemind').addEventListener('change', syncRemindUI);
  $('#eRemindAt').addEventListener('change', syncRemindUI);

  let prevPreset = '';
  $('#eRepeat').addEventListener('focus', () => { prevPreset = $('#eRepeat').value; });
  $('#eRepeat').addEventListener('change', () => {
    if ($('#eRepeat').value === 'custom' && prevPreset !== 'custom') {
      const sel = $('#eRepeat');
      sel.value = prevPreset;
      const base = readRule() || { freq: 'weekly', interval: 1 };
      sel.value = 'custom';
      fillCustom(base, $('#eDate').value);
    }
    prevPreset = $('#eRepeat').value;
    if ($('#eRepeat').value && !$('#eDate').value) $('#eDate').value = todayS();
    syncRepeatUI();
  });
  for (const id of ['#rInterval', '#rFreq', '#rUntil', '#rMonthBy']) $(id).addEventListener('change', syncRepeatUI);
  $('#rDays').addEventListener('click', e => {
    const b = e.target.closest('button[data-wd]');
    if (!b) return;
    b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
    syncRepeatUI();
  });

  // checklist
  $('#eChecklist').addEventListener('change', e => {
    const li = e.target.closest('[data-cid]');
    if (!li || e.target.type !== 'checkbox') return;
    const c = ed.checklist.find(x => x.id === li.dataset.cid);
    if (c) c.done = e.target.checked;
    li.classList.toggle('done', e.target.checked);
  });
  $('#eChecklist').addEventListener('input', e => {
    if (!e.target.matches('.ci-text')) return;
    const c = ed.checklist.find(x => x.id === e.target.closest('[data-cid]').dataset.cid);
    if (c) c.text = e.target.value;
  });
  $('#eChecklist').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('.ci-text')) { e.preventDefault(); $('#eCheckNew').focus(); }
  });
  $('#eChecklist').addEventListener('click', e => {
    const b = e.target.closest('[data-cdel]');
    if (!b) return;
    ed.checklist = ed.checklist.filter(x => x.id !== b.closest('[data-cid]').dataset.cid);
    renderChecklist();
  });
  $('#eCheckNew').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = e.target.value.trim();
    if (!text) return;
    ed.checklist.push({ id: uid(), text, done: false });
    e.target.value = '';
    renderChecklist();
  });

  // ata
  $('#eAtaTpl').addEventListener('click', () => {
    const ta = $('#eNotes');
    ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n\n${ATA}` : ATA;
    ta.focus();
    ta.setSelectionRange(ta.value.indexOf('- ') + 2, ta.value.indexOf('- ') + 2);
  });
  $('#eAtaTasks').addEventListener('click', createFromMinutes);

  // comentários
  $('#eCommentSend').addEventListener('click', sendComment);
  $('#eComment').addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendComment(); }
  });
  $('#eActivity').addEventListener('click', async e => {
    const b = e.target.closest('[data-del-comment]');
    if (!b || !ed?.id) return;
    try {
      await api('DELETE', `/api/comments/${b.dataset.delComment}`);
      loadActivity(ed.id);
    } catch (err) {
      toast(err.message);
    }
  });

  $('#eDelete').addEventListener('click', remove);
  $('#eIcs').addEventListener('click', () => {
    const it = itemById(ed?.id);
    if (!it) return;
    if (!it.date) { toast('Defina uma data para exportar.'); return; }
    const name = norm(it.title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'evento';
    download(`${name}.ics`, toICS([it]), 'text/calendar');
  });

  initAccount();
}

/* ---------------- conta: nome, email e senha ---------------- */
const acc = $('#accountDlg');

// Com envio de email, trocar o email passa por um código (o atual vale até confirmar o novo).
// Sem envio, o email só fica guardado e é salvo junto com o resto.
function emailSectionHTML() {
  if (!S.mail) {
    return `
    <label class="field"><span>Email</span><input id="aEmail" type="email" value="${esc(S.me.email || '')}" maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false"></label>
    <p class="muted small">Este servidor ainda não envia emails: o endereço fica guardado e a confirmação é pedida quando o envio for ligado.</p>`;
  }
  return `
    <div class="field acc-email">
      <span>Email</span>
      <div class="acc-email-cur">
        <b id="aEmailCur">${esc(S.me.email || 'sem email')}</b>
        ${S.me.emailVerified ? '<span class="acc-ok">confirmado</span>' : ''}
        <button type="button" class="btn-link sm" data-acc="edit">Trocar</button>
      </div>
      <div class="acc-email-step" id="aEmailStep" hidden>
        <input id="aEmail" type="email" placeholder="novo@email.com" maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" aria-label="Novo email">
        <button type="button" class="btn-ghost sm" data-acc="send">Enviar código</button>
      </div>
      <div class="acc-email-step" id="aCodeStep" hidden>
        <input id="aCode" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="Código recebido">
        <button type="button" class="btn-primary sm" data-acc="confirm">Confirmar</button>
      </div>
      <p id="aEmailMsg" class="muted small" role="status"></p>
    </div>`;
}

function emailMsg(text, error = false) {
  const el = $('#aEmailMsg');
  el.textContent = text;
  el.className = error ? 'form-error' : 'muted small';
}

async function sendEmailCode(btn) {
  const email = $('#aEmail').value.trim();
  if (!email) { emailMsg('Digite o novo email.', true); return; }
  btn.disabled = true;
  try {
    await api('POST', '/api/email/code', { email });
    $('#aCodeStep').hidden = false;
    $('#aCode').value = '';
    $('#aCode').focus();
    emailMsg(`Enviamos um código para ${email}. O email atual continua valendo até você confirmar.`);
  } catch (e) {
    emailMsg(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function confirmEmailCode(btn) {
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/email/verify', { code: $('#aCode').value });
    S.me = r.user;
    $('#aEmailCur').textContent = r.user.email;
    $('#aEmailStep').hidden = true;
    $('#aCodeStep').hidden = true;
    emailMsg('Email trocado e confirmado.');
  } catch (e) {
    emailMsg(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

export function openAccount() {
  $('#accError').textContent = '';
  $('#accTitle').textContent = 'Minha conta';
  $('#accSubmit').textContent = 'Salvar';
  $('#accBody').innerHTML = `
    <label class="field"><span>Nome</span><input id="aName" value="${esc(S.me.name)}" maxlength="80" autocomplete="name"></label>
    <p class="muted small">Usuário: <b>${esc(S.me.username)}</b> · é por ele que seus amigos te adicionam.</p>
    ${emailSectionHTML()}
    <fieldset class="acc-pw">
      <legend>Trocar senha (opcional)</legend>
      <label class="field"><span>Senha atual</span><input id="aCur" type="password" autocomplete="current-password"></label>
      <label class="field"><span>Nova senha</span><input id="aNew" type="password" autocomplete="new-password"></label>
      <label class="field"><span>Repita a nova senha</span><input id="aNew2" type="password" autocomplete="new-password"></label>
    </fieldset>`;
  acc.showModal();
  $('#aName').focus();
}

function initAccount() {
  $$('[data-dlg-close]', acc).forEach(b => b.addEventListener('click', () => acc.close()));
  acc.addEventListener('click', e => {
    const b = e.target.closest('[data-acc]');
    if (!b) return;
    if (b.dataset.acc === 'edit') { $('#aEmailStep').hidden = false; $('#aEmail').focus(); }
    else if (b.dataset.acc === 'send') sendEmailCode(b);
    else if (b.dataset.acc === 'confirm') confirmEmailCode(b);
  });
  // Enter no email novo ou no código não salva o formulário: envia / confirma
  acc.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !S.mail) return;
    if (e.target.id === 'aEmail') { e.preventDefault(); sendEmailCode($('[data-acc="send"]')); }
    if (e.target.id === 'aCode') { e.preventDefault(); confirmEmailCode($('[data-acc="confirm"]')); }
  });
  acc.addEventListener('input', e => {
    if (e.target.id === 'aCode') e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });
  $('#accountForm').addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('#accError');
    err.textContent = '';
    const btn = $('#accSubmit');
    btn.disabled = true;
    try {
      const body = { name: $('#aName').value };
      if (!S.mail) body.email = $('#aEmail').value;
      if ($('#aNew').value || $('#aCur').value) {
        if ($('#aNew').value !== $('#aNew2').value) throw new Error('As duas novas senhas não são iguais.');
        body.currentPassword = $('#aCur').value;
        body.newPassword = $('#aNew').value;
      }
      const r = await api('PATCH', '/api/me', body);
      S.me = r.user;
      const u = S.users.find(x => x.id === r.user.id);
      if (u) u.name = r.user.name;
      acc.close();
      render();
      toast(body.newPassword ? 'Senha trocada. Outros aparelhos vão pedir login de novo.' : 'Conta atualizada');
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
    }
  });
}
