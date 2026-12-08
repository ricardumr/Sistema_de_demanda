// Utilitários de texto, datas para exibição e DOM.
// Nada aqui acessa o DOM no carregamento, para o módulo poder ser testado no Node.
import { pad, diffDays, weekday, localToday } from './recur.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[.,;:]+$/, '');
export const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
export const firstLine = s => (String(s).split('\n').find(l => l.trim()) || '').trim();
export const todayS = () => localToday();
export const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
export const dateObj = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

// crypto.randomUUID só existe em contexto seguro (https ou localhost);
// pela rede local (http://192.168...) usamos getRandomValues, que funciona sempre.
export function uid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

export const STATUS_LABEL = { afazer: 'A fazer', andamento: 'Em andamento', aguardando: 'Aguardando', concluida: 'Concluída' };
export const PRIO_LABEL = { alta: 'Alta', media: 'Média', baixa: 'Baixa' };
export const PRIO_W = { alta: 0, media: 1, baixa: 2 };
const WD_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const WD_LETTER = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
export const WD_ABBR = WD_SHORT;

// t: o "hoje" de referência (o servidor passa o hoje do fuso da pessoa)
export function fmtDate(s, t = todayS()) {
  if (!s) return '';
  const n = diffDays(s, t);
  if (n === 0) return 'Hoje';
  if (n === 1) return 'Amanhã';
  if (n === -1) return 'Ontem';
  const [y, m, d] = s.split('-').map(Number);
  const dm = `${pad(d)}/${pad(m)}` + (y !== Number(t.slice(0, 4)) ? `/${y}` : '');
  if (n < 0) return `${dm} · ${-n} dias de atraso`;
  if (n < 7) return `${WD_SHORT[weekday(s)]}, ${dm}`;
  return dm;
}
export const fmtShort = s => { const [, m, d] = s.split('-'); return `${d}/${m}`; };
export const fmtLong = s => cap(dateObj(s).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));
export const fmtTime = (start, end) => (start ? (end ? `${start}–${end}` : start) : '');

export function relTime(ms) {
  const diff = Date.now() - ms;
  if (diff < 60e3) return 'agora';
  if (diff < 3600e3) return `há ${Math.floor(diff / 60e3)} min`;
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const ds = localToday(d), t = todayS();
  if (ds === t) return `hoje ${hm}`;
  if (diffDays(t, ds) === 1) return `ontem ${hm}`;
  return `${fmtShort(ds)} ${hm}`;
}

export function initials(name) {
  const p = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '?';
  return (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

export const isUrl = s => /^https?:\/\/\S+$/i.test(String(s).trim());

export function tagHue(tag) {
  let h = 0;
  for (const c of tag) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/* ---------- Toast com "Desfazer" ---------- */
let toastTimer;
export function toast(msg, undo, actionLabel = 'Desfazer') {
  const el = document.getElementById('toast');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button type="button">${esc(actionLabel)}</button>` : ''}`;
  if (undo) el.querySelector('button').onclick = () => { el.classList.remove('show'); undo(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), undo ? 6000 : 2800);
}

export function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
