// Lembrete diário de demandas: toca todo dia num horário, da data de início até o prazo,
// e fica mais insistente (e com prioridade maior) conforme o prazo chega.
// Funções puras, usadas no navegador e testadas no Node.
import { diffDays, addDays, toMin } from './recur.js';

// 0 normal · 1 atenção (laranja, prioridade sobe um nível) · 2 urgente (vermelho, prioridade alta) · 3 atrasada
export const LEVEL_NAME = ['normal', 'atencao', 'urgente', 'atrasada'];
const UP = { baixa: 'media', media: 'alta', alta: 'alta' };
export const REPEAT_EVERY = 180;    // minutos: no dia do prazo e depois dele, repete a cada 3 horas…
const LAST_SLOT = 22 * 60;          // …mas não depois das 22h

const short = s => { const [, m, d] = s.split('-'); return `${d}/${m}`; };

export const hasDaily = it => !!it && it.kind === 'demanda' && !!it.date && !!it.remindAt;

// Quantos dias antes do prazo começa a "atenção": 1/4 do período, entre 2 e 7 dias (sem data de início: 3)
export function attentionDays(it) {
  if (!it.startDate || !it.date) return 3;
  return Math.min(7, Math.max(2, Math.round(diffDays(it.date, it.startDate) / 4)));
}

// { level, left } de uma demanda aberta com lembrete diário; null se não se aplica
export function urgency(it, today) {
  if (!hasDaily(it) || it.status === 'concluida') return null;
  const left = diffDays(it.date, today);
  let level = 0;
  if (left < 0) level = 3;
  else if (left <= 1) level = 2;
  else if (left <= attentionDays(it)) level = 1;
  return { level, left };
}

// Prioridade que vale agora: a definida, ou maior se o prazo estiver perto
export function effPrio(it, today) {
  const u = urgency(it, today);
  if (!u || u.level === 0) return it.prio;
  return u.level === 1 ? UP[it.prio] || it.prio : 'alta';
}

// Horários do dia (em minutos) em que o lembrete toca; vazio se hoje não toca
export function dailySlots(it, today) {
  const u = urgency(it, today);
  if (!u || (it.startDate && today < it.startDate)) return [];
  const first = toMin(it.remindAt);
  const out = [first];
  if (u.left <= 0) for (let m = first + REPEAT_EVERY; m < LAST_SLOT; m += REPEAT_EVERY) out.push(m);
  return out;
}

export function urgencyLabel(u) {
  if (u.left < 0) return `Atrasada há ${-u.left} dia${u.left === -1 ? '' : 's'}`;
  if (u.left === 0) return 'Prazo hoje';
  if (u.left === 1) return 'Prazo amanhã';
  return `Faltam ${u.left} dias`;
}

// Explica, com as datas desta demanda, como o lembrete vai se comportar (aparece no formulário)
export function describeDaily(it) {
  if (!it.remindAt) return '';
  if (!it.date) return 'Escolha a data de fim (prazo) para o lembrete diário.';
  const from = it.startDate ? `de ${short(it.startDate)} ` : '';
  const att = addDays(it.date, -attentionDays(it));
  const urg = addDays(it.date, -1);
  const begin = it.startDate || '';
  let steps;
  if (begin && urg <= begin) steps = 'Já começa vermelho, com prioridade alta.';
  else if (begin && att <= begin) steps = `Já começa laranja (prioridade sobe um nível); a partir de ${short(urg)}, vermelho e prioridade alta.`;
  else steps = `A partir de ${short(att)} fica laranja (prioridade sobe um nível); a partir de ${short(urg)}, vermelho e prioridade alta.`;
  return `Toca todo dia às ${it.remindAt} ${from}até o prazo (${short(it.date)}). ${steps} No dia do prazo, e se atrasar, repete a cada ${REPEAT_EVERY / 60} horas até ser concluída.`;
}
