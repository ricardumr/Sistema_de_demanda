// Cálculo dos lembretes que estão na hora (o mesmo na página e no servidor de notificações push).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueReminders, reminderText, reminderUrl, wallNow, wallAt } from '../public/js/remindcalc.js';

const at = (date, hm) => { const [h, m] = hm.split(':').map(Number); return { date, min: h * 60 + m }; };
const item = o => ({
  id: 'x1', kind: 'demanda', title: 'Item', status: 'afazer', prio: 'media', date: null, start: null, end: null,
  location: '', assignees: [], recur: null, skip: [], remind: null, remindAt: null, startDate: null, ...o,
});
const keys = (items, now, me = 1) => dueReminders(items, me, now).map(r => r.key);

test('relógio da pessoa pelo fuso, inclusive perto da meia-noite', () => {
  assert.deepEqual(wallNow('America/Sao_Paulo', new Date('2026-12-08T12:30:00Z')), { date: '2026-12-08', min: 9 * 60 + 30 });
  assert.deepEqual(wallNow('America/Sao_Paulo', new Date('2026-12-09T01:30:00Z')), { date: '2026-12-08', min: 22 * 60 + 30 });
  assert.deepEqual(wallNow('UTC', new Date('2026-12-09T00:00:00Z')), { date: '2026-12-09', min: 0 });
  assert.equal(wallAt('2026-12-09', 0) - wallAt('2026-12-08', 1439), 1);
});

test('reunião: avisa X minutos antes e até 15 minutos depois de começar', () => {
  const r = item({ id: 'r1', kind: 'reuniao', title: 'Reunião', date: '2026-12-08', start: '10:00', remind: 15, location: 'Sala 2' });
  assert.deepEqual(keys([r], at('2026-12-08', '09:44')), []);
  assert.deepEqual(keys([r], at('2026-12-08', '09:45')), ['r1|2026-12-08|10:00|15']);
  assert.deepEqual(keys([r], at('2026-12-08', '10:15')), ['r1|2026-12-08|10:00|15']);
  assert.deepEqual(keys([r], at('2026-12-08', '10:16')), []);
  const [due] = dueReminders([r], 1, at('2026-12-08', '09:50'));
  assert.equal(due.at, wallAt('2026-12-08', 9 * 60 + 45));
  assert.deepEqual(reminderText(due, '2026-12-08'), { title: 'Reunião', body: 'Hoje às 10:00 · Sala 2', level: 0 });
  assert.equal(reminderUrl(due.it, due.date), '/?abrir=r1&dia=2026-12-08');
});

test('reunião de amanhã cedo avisada na véspera (lembrete de 1 dia)', () => {
  const r = item({ id: 'r2', kind: 'reuniao', date: '2026-12-09', start: '08:00', remind: 1440 });
  assert.deepEqual(keys([r], at('2026-12-08', '08:00')), ['r2|2026-12-09|08:00|1440']);
  assert.match(reminderText(dueReminders([r], 1, at('2026-12-08', '08:00'))[0], '2026-12-08').body, /^Amanhã às 08:00/);
});

test('demanda sem horário: toca às 9h do dia do prazo e vale o dia todo', () => {
  const d = item({ id: 'd1', date: '2026-12-08', remind: 0 });
  assert.deepEqual(keys([d], at('2026-12-08', '08:59')), []);
  assert.deepEqual(keys([d], at('2026-12-08', '09:00')), ['d1|2026-12-08||0']);
  assert.deepEqual(keys([d], at('2026-12-08', '23:59')), ['d1|2026-12-08||0']);
  assert.equal(reminderText(dueReminders([d], 1, at('2026-12-08', '10:00'))[0], '2026-12-08').body, 'Prazo: Hoje');
});

test('lembrete diário: a chave é a posição do aviso no dia', () => {
  const d = item({ id: 'd2', title: 'Relatório', date: '2026-12-13', startDate: '2026-12-08', remindAt: '09:00' });
  assert.deepEqual(keys([d], at('2026-12-08', '08:59')), []);
  assert.deepEqual(keys([d], at('2026-12-08', '09:00')), ['d2|dia|2026-12-08|0']);
  assert.deepEqual(keys([d], at('2026-12-07', '10:00')), [], 'antes da data de início não toca');
  const [due] = dueReminders([d], 1, at('2026-12-08', '09:30'));
  assert.deepEqual(reminderText(due, '2026-12-08'), { title: 'Relatório', body: 'Faltam 5 dias · prazo 13/12', level: 0 });
  // No dia do prazo repete a cada 3 horas: 9h, 12h, 15h, 18h, 21h
  assert.deepEqual(keys([d], at('2026-12-13', '15:30')), ['d2|dia|2026-12-13|2']);
  assert.equal(dueReminders([d], 1, at('2026-12-13', '15:30'))[0].at, wallAt('2026-12-13', 15 * 60));
  assert.equal(reminderText(dueReminders([d], 1, at('2026-12-13', '15:30'))[0], '2026-12-13').level, 2);
});

test('concluída, sem lembrete ou de outra pessoa: não toca', () => {
  const base = { date: '2026-12-08', remind: 0 };
  assert.deepEqual(keys([item({ ...base, status: 'concluida' })], at('2026-12-08', '10:00')), []);
  assert.deepEqual(keys([item({ date: '2026-12-08' })], at('2026-12-08', '10:00')), []);
  assert.deepEqual(keys([item({ ...base, assignees: [2] })], at('2026-12-08', '10:00'), 1), [], 'responsável é outra pessoa');
  assert.equal(keys([item({ ...base, assignees: [1, 2] })], at('2026-12-08', '10:00'), 1).length, 1);
  assert.equal(keys([item({ ...base, kind: 'reuniao', status: 'concluida' })], at('2026-12-08', '10:00')).length, 1, 'reunião não tem status');
});
