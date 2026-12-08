// Lembretes: aviso do sistema (quando o navegador permite) + aviso na própria página + som.
// Funcionam enquanto o sistema estiver aberto em alguma aba.
import { S, isDone, isMeeting } from './state.js';
import { occurrences, addDays, toMin } from './recur.js';
import { $, esc, todayS, fmtDate, fmtShort } from './util.js';
import { urgency, urgencyLabel, dailySlots } from './urgency.js';
import { ICON } from './views.js';

const KEY_FIRED = 'demandas.lembretes.disparados';
const KEY_ON = 'demandas.lembretes.ativos';
const baseTitle = document.title;
let openItem = () => {};
let unseen = 0;

export const remindersOn = () => localStorage.getItem(KEY_ON) !== '0';
// Avisos do sistema só existem em https ou em localhost; pela rede local (http://192...) ficam só os da página
export const canSystemNotify = () => 'Notification' in window && window.isSecureContext;

function loadFired() {
  try { return JSON.parse(localStorage.getItem(KEY_FIRED) || '{}'); } catch { return {}; }
}

export function bellState() {
  if (!remindersOn()) return { on: false, label: 'Lembretes desligados. Clique para ligar.' };
  if (!canSystemNotify()) return { on: true, label: 'Lembretes ligados (aviso na página, enquanto o sistema estiver aberto). Clique para desligar.' };
  if (Notification.permission === 'granted') return { on: true, label: 'Lembretes ligados (aviso do sistema). Clique para desligar.' };
  if (Notification.permission === 'denied') return { on: true, label: 'Lembretes ligados só na página: o navegador bloqueou os avisos do sistema. Clique para desligar.' };
  return { on: true, label: 'Lembretes ligados na página. Clique para permitir também os avisos do sistema.' };
}

export async function toggleReminders() {
  if (!remindersOn()) {
    localStorage.setItem(KEY_ON, '1');
    if (canSystemNotify() && Notification.permission === 'default') await Notification.requestPermission();
    return true;
  }
  if (canSystemNotify() && Notification.permission === 'default') {
    await Notification.requestPermission();
    return true;
  }
  localStorage.setItem(KEY_ON, '0');
  return false;
}

const at = (date, min) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d, Math.floor(min / 60), min % 60).getTime();
};

function check() {
  if (!remindersOn() || !S.me) return;
  const now = Date.now();
  const t = todayS();
  const fired = loadFired();
  let changed = false;

  for (const it of S.items) {
    if (!isMeeting(it) && isDone(it)) continue;
    if (it.assignees.length && !it.assignees.includes(S.me.id)) continue;   // é de outra pessoa
    if (it.remindAt) {
      // Lembrete diário: toca no último horário de hoje que já passou (se abriu o sistema mais tarde, toca na hora).
      // A chave usa a posição do aviso no dia (1º, 2º…), não o horário: mudar o horário não repete o aviso de hoje.
      let n = -1;
      for (const [i, m] of dailySlots(it, t).entries()) if (now >= at(t, m)) n = i;
      if (n < 0) continue;
      const key = `${it.id}|dia|${t}|${n}`;
      if (fired[key]) continue;
      fired[key] = now;
      changed = true;
      fire(it, it.date, key, urgency(it, t));
      continue;
    }
    if (it.remind == null || !it.date) continue;
    for (const d of occurrences(it, addDays(t, -1), addDays(t, 3))) {
      const ref = at(d, it.start ? toMin(it.start) : 540);   // sem horário: 9h do dia
      const trigger = ref - it.remind * 60e3;
      const until = it.start ? ref + 15 * 60e3 : at(d, 1439);
      if (now < trigger || now > until) continue;
      const key = `${it.id}|${d}|${it.start || ''}|${it.remind}`;
      if (fired[key]) continue;
      fired[key] = now;
      changed = true;
      fire(it, d, key);
    }
  }
  for (const [k, v] of Object.entries(fired)) if (now - v > 4 * 864e5) { delete fired[k]; changed = true; }
  if (changed) localStorage.setItem(KEY_FIRED, JSON.stringify(fired));
}

// u: urgência do lembrete diário ({ level, left }); sem ele, é o lembrete de "X minutos antes"
function fire(it, date, key, u = null) {
  let body;
  if (u) body = `${urgencyLabel(u)} · prazo ${fmtShort(it.date)}${it.start ? ` às ${it.start}` : ''}`;
  else {
    const when = it.start
      ? `${date === todayS() ? 'Hoje' : fmtDate(date)} às ${it.start}`
      : `${isMeeting(it) ? '' : 'Prazo: '}${fmtDate(date)}`;
    body = [when, it.location].filter(Boolean).join(' · ');
  }
  const level = u ? u.level : 0;

  if (canSystemNotify() && Notification.permission === 'granted') {
    try {
      // Urgente ou atrasada: o aviso do sistema fica na tela até a pessoa clicar
      const n = new Notification(it.title, { body, tag: key, icon: '/icon.svg', requireInteraction: level >= 2 });
      n.onclick = () => { window.focus(); openItem(it.id, date); n.close(); };
    } catch { /* alguns navegadores não permitem: fica o aviso da página */ }
  }

  const box = document.createElement('div');
  box.className = `rem card lvl-${level}`;
  box.innerHTML = `
    <span class="rem-ico" aria-hidden="true">${ICON.bell}</span>
    <div class="rem-text"><b>${esc(it.title)}</b><span>${esc(body)}</span></div>
    <button type="button" class="btn-primary sm" data-r="open">Abrir</button>
    <button type="button" class="icon-btn sm" data-r="close" aria-label="Dispensar">×</button>`;
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-r]');
    if (!b) return;
    if (b.dataset.r === 'open') openItem(it.id, date);
    box.remove();
  });
  $('#reminders').appendChild(box);
  beep(level);
  if (document.hidden) {
    unseen++;
    document.title = `(${unseen}) ${baseTitle}`;
  }
}

// Quanto mais perto do prazo, mais notas e mais alto
const TONES = [[880, 1175], [880, 1175, 880], [988, 1319, 988, 1319], [988, 1319, 988, 1319]];
let audio;
function beep(level = 0) {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    const vol = level >= 2 ? 0.22 : 0.15;
    for (const [i, f] of TONES[level].entries()) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(vol, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.connect(g).connect(audio.destination);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 0.17);
    }
  } catch { /* sem som: tudo bem */ }
}

export function startReminders(open) {
  openItem = open;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { unseen = 0; document.title = baseTitle; }
  });
  check();
  setInterval(check, 20000);
}

export const checkReminders = check;
