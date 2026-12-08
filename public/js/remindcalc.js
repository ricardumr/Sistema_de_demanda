// Quais lembretes estão na hora. Usado pela página (aviso na tela) e pelo servidor (notificação push),
// para os dois tocarem nos mesmos momentos e com a mesma chave (assim um não repete o outro).
// Trabalha no relógio da pessoa: data e minutos locais, sem fuso. Funções puras, testadas no Node.
import { occurrences, addDays, toMin, localToday } from './recur.js';
import { urgency, urgencyLabel, dailySlots } from './urgency.js';
import { fmtDate, fmtShort } from './util.js';

// Um momento do relógio da pessoa como número comparável (minutos)
export const wallAt = (date, min) => {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 60e3 + min;
};

// Agora no relógio da pessoa: { date, min }. Sem tz, usa o fuso deste aparelho.
export function wallNow(tz = '', now = new Date()) {
  if (!tz) return { date: localToday(now), min: now.getHours() * 60 + now.getMinutes() };
  const p = {};
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  for (const x of fmt.formatToParts(now)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

// Lembretes que já deviam ter tocado e ainda valem agora: [{ it, date, key, at, u }]
//   date: a ocorrência · key: identifica o aviso (não toca duas vezes) · at: quando devia tocar
//   u: urgência do lembrete diário ({ level, left }); null no lembrete de "X minutos antes"
export function dueReminders(items, meId, now) {
  const t = now.date;
  const nowW = wallAt(t, now.min);
  const out = [];
  for (const it of items) {
    if (it.kind !== 'reuniao' && it.status === 'concluida') continue;
    if (it.assignees?.length && !it.assignees.includes(meId)) continue;   // é de outra pessoa
    if (it.remindAt) {
      // Lembrete diário: vale o último horário de hoje que já passou.
      // A chave usa a posição do aviso no dia (1º, 2º…), não o horário: mudar o horário não repete o aviso de hoje.
      let n = -1, at = 0;
      for (const [i, m] of dailySlots(it, t).entries()) if (nowW >= wallAt(t, m)) { n = i; at = wallAt(t, m); }
      if (n >= 0) out.push({ it, date: it.date, key: `${it.id}|dia|${t}|${n}`, at, u: urgency(it, t) });
      continue;
    }
    if (it.remind == null || !it.date) continue;
    for (const d of occurrences(it, addDays(t, -1), addDays(t, 3))) {
      const ref = wallAt(d, it.start ? toMin(it.start) : 540);   // sem horário: 9h do dia
      const at = ref - it.remind;
      const until = it.start ? ref + 15 : wallAt(d, 1439);
      if (nowW < at || nowW > until) continue;
      out.push({ it, date: d, key: `${it.id}|${d}|${it.start || ''}|${it.remind}`, at, u: null });
    }
  }
  return out;
}

// Título, texto e nível (0 a 3) do aviso. today: o hoje da pessoa
export function reminderText({ it, date, u }, today) {
  if (u) {
    return { title: it.title, body: `${urgencyLabel(u)} · prazo ${fmtShort(it.date)}${it.start ? ` às ${it.start}` : ''}`, level: u.level };
  }
  const when = it.start
    ? `${date === today ? 'Hoje' : fmtDate(date, today)} às ${it.start}`
    : `${it.kind === 'reuniao' ? '' : 'Prazo: '}${fmtDate(date, today)}`;
  return { title: it.title, body: [when, it.location].filter(Boolean).join(' · '), level: 0 };
}

// Endereço que abre o item quando a pessoa toca no aviso
export const reminderUrl = (it, date) => `/?abrir=${encodeURIComponent(it.id)}${date ? `&dia=${date}` : ''}`;
