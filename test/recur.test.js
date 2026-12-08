import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, weekday, isDate, cleanRule, occurrences, nextOccurrence, describeRule, toICS,
} from '../public/js/recur.js';

test('datas básicas', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(weekday('2026-12-02'), 3);           // quarta-feira
  assert.ok(isDate('2024-02-29'));
  assert.ok(!isDate('2026-02-29'));
  assert.ok(!isDate('2026-13-01'));
});

test('cleanRule descarta lixo e normaliza', () => {
  assert.equal(cleanRule(null), null);
  assert.equal(cleanRule({ freq: 'hourly' }), null);
  assert.deepEqual(cleanRule({ freq: 'weekly', interval: '2', days: [5, 1, 1, 9] }), { freq: 'weekly', interval: 2, days: [1, 5] });
  assert.deepEqual(cleanRule({ freq: 'monthly', interval: 0, monthBy: 'x', until: '2027-02-30' }), { freq: 'monthly', interval: 1 });
});

test('toda semana, segunda e quarta', () => {
  const it = { date: '2026-11-30', recur: { freq: 'weekly', interval: 1, days: [1, 3] } };
  assert.deepEqual(occurrences(it, '2026-11-29', '2026-12-10'), ['2026-11-30', '2026-12-02', '2026-12-07', '2026-12-09']);
});

test('a cada 2 semanas respeita a paridade', () => {
  const it = { date: '2026-12-01', recur: { freq: 'weekly', interval: 2 } };   // terça
  assert.deepEqual(occurrences(it, '2026-12-01', '2026-12-31'), ['2026-12-01', '2026-12-15', '2026-12-29']);
});

test('dias úteis e exceções', () => {
  const it = { date: '2026-12-04', recur: { freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] }, skip: ['2026-12-08'] };
  assert.deepEqual(occurrences(it, '2026-12-01', '2026-12-09'), ['2026-12-04', '2026-12-07', '2026-12-09']);
});

test('mensal: mesmo dia, 2ª terça e última sexta', () => {
  const dia = { date: '2026-01-31', recur: { freq: 'monthly', interval: 1 } };
  assert.deepEqual(occurrences(dia, '2026-01-01', '2026-05-31'), ['2026-01-31', '2026-03-31', '2026-05-31']);

  const nth = { date: '2026-12-08', recur: { freq: 'monthly', interval: 1, monthBy: 'nth' } };   // 2ª terça
  assert.deepEqual(occurrences(nth, '2026-12-01', '2027-02-28'), ['2026-12-08', '2027-01-12', '2027-02-09']);

  const last = { date: '2026-12-25', recur: { freq: 'monthly', interval: 1, monthBy: 'last' } };  // última sexta
  assert.deepEqual(occurrences(last, '2026-12-01', '2027-02-28'), ['2026-12-25', '2027-01-29', '2027-02-26']);
});

test('até (until) encerra a série', () => {
  const it = { date: '2026-12-01', recur: { freq: 'daily', interval: 1, until: '2026-12-03' } };
  assert.deepEqual(occurrences(it, '2026-11-01', '2026-12-31'), ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.equal(nextOccurrence(it, '2026-12-03'), null);
});

test('a data inicial conta mesmo fora da regra', () => {
  const it = { date: '2026-12-02', recur: { freq: 'weekly', interval: 1, days: [5] } };   // começa numa quarta, repete às sextas
  assert.deepEqual(occurrences(it, '2026-12-01', '2026-12-11'), ['2026-12-02', '2026-12-04', '2026-12-11']);
});

test('nextOccurrence pula atrasos até hoje', () => {
  const it = { date: '2026-11-02', recur: { freq: 'weekly', interval: 1 } };   // segundas
  assert.equal(nextOccurrence(it, '2026-11-02'), '2026-11-09');
  assert.equal(nextOccurrence(it, '2026-11-02', '2026-12-02'), '2026-12-07');
});

test('describeRule em português', () => {
  assert.equal(describeRule({ freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] }, '2026-12-01'), 'Todo dia útil (seg a sex)');
  assert.equal(describeRule({ freq: 'weekly', interval: 2 }, '2026-12-01'), 'A cada 2 semanas (ter)');
  assert.equal(describeRule({ freq: 'monthly', interval: 1, monthBy: 'nth' }, '2026-12-08'), 'Todo mês, na 2ª terça');
  assert.equal(describeRule({ freq: 'monthly', interval: 1, monthBy: 'last' }, '2026-12-26'), 'Todo mês, no último sábado');
  assert.equal(describeRule({ freq: 'daily', interval: 1, until: '2027-01-05' }, '2026-12-01'), 'Todo dia, até 05/01/2027');
});

test('toICS gera eventos com repetição, exceção e lembrete', () => {
  const ics = toICS([
    { id: 'a1', kind: 'reuniao', title: 'Daily, equipe; vendas', date: '2026-12-07', start: '09:00', end: '09:15',
      recur: { freq: 'weekly', interval: 1, days: [1, 3] }, skip: ['2026-12-09'], remind: 10, notes: 'linha 1\nlinha 2' },
    { id: 'b2', kind: 'demanda', title: 'Relatório', date: '2026-12-10', start: null, end: null, recur: null, remind: 0 },
  ], { stamp: new Date('2026-12-02T12:00:00Z') });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261207T090000\r\nDTEND:20261207T091500/);
  assert.match(ics, /SUMMARY:Daily\\, equipe\\; vendas/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=MO,WE/);
  assert.match(ics, /EXDATE:20261209T090000/);
  assert.match(ics, /TRIGGER:-PT10M/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261211/);
  assert.match(ics, /SUMMARY:Prazo: Relatório/);
  assert.match(ics, /TRIGGER:PT540M/);
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, line);
});

test('toICS: lembrete diário vira aviso na véspera e no dia do prazo', () => {
  const ics = toICS([
    { id: 'c3', kind: 'demanda', title: 'Proposta', date: '2026-12-20', startDate: '2026-12-01', start: null, end: null, recur: null, remind: null, remindAt: '08:30' },
    { id: 'd4', kind: 'demanda', title: 'Entrega', date: '2026-12-20', start: '14:00', end: null, recur: null, remind: null, remindAt: '09:00' },
  ], { stamp: new Date('2026-12-02T12:00:00Z') });
  const [allDay, timed] = ics.split('BEGIN:VEVENT').slice(1);
  assert.match(allDay, /TRIGGER:-PT930M/, 'véspera às 8h30 (relativo à meia-noite do prazo)');
  assert.match(allDay, /TRIGGER:PT510M/, 'dia do prazo às 8h30');
  assert.match(timed, /TRIGGER:-PT1740M/, 'véspera às 9h (relativo às 14h do prazo)');
  assert.match(timed, /TRIGGER:-PT300M/, 'dia do prazo às 9h');
});
