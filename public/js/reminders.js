// Lembretes: aviso do sistema (quando o navegador permite) + aviso na própria página + som.
// Estes funcionam enquanto o sistema estiver aberto em alguma aba; com o sistema fechado,
// quem avisa é o servidor, por notificação push (push.js). Os dois usam o mesmo cálculo (remindcalc.js).
import { S } from './state.js';
import { $, esc } from './util.js';
import { dueReminders, reminderText, reminderUrl, wallNow } from './remindcalc.js';
import { systemNotify } from './push.js';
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

// Se abriu o sistema mais tarde, o lembrete do dia toca na hora (a chave evita repetir)
function check() {
  if (!remindersOn() || !S.me) return;
  const now = Date.now();
  const wall = wallNow();
  const fired = loadFired();
  let changed = false;
  for (const r of dueReminders(S.items, S.me.id, wall)) {
    if (fired[r.key]) continue;
    fired[r.key] = now;
    changed = true;
    fire(r, wall.date);
  }
  for (const [k, v] of Object.entries(fired)) if (now - v > 4 * 864e5) { delete fired[k]; changed = true; }
  if (changed) localStorage.setItem(KEY_FIRED, JSON.stringify(fired));
}

function fire(r, today) {
  const { it, date, key } = r;
  const { title, body, level } = reminderText(r, today);
  // Urgente ou atrasada: o aviso do sistema fica na tela até a pessoa clicar
  systemNotify(title, { body, tag: key, url: reminderUrl(it, date), urgent: level >= 2 }, () => openItem(it.id, date));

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
