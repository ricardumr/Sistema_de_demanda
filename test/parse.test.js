import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuick, timeOf } from '../public/js/parse.js';
import { addDays, weekday, localToday } from '../public/js/recur.js';

const today = localToday();
const nextWd = wd => addDays(today, (wd - weekday(today) + 7) % 7);
const users = [{ id: 1, username: 'miguel', name: 'Miguel Machado' }, { id: 2, username: 'ana', name: 'Ana Souza' }];

test('horários', () => {
  assert.equal(timeOf('14h'), '14:00');
  assert.equal(timeOf('9h30'), '09:30');
  assert.equal(timeOf('14:30'), '14:30');
  assert.equal(timeOf('14hs'), '14:00');
  assert.equal(timeOf('14'), null);
  assert.equal(timeOf('25h'), null);
});

test('texto da versão anterior continua funcionando', () => {
  const p = parseQuick('Enviar relatório sexta !alta');
  assert.equal(p.title, 'Enviar relatório');
  assert.equal(p.date, nextWd(5));
  assert.equal(p.prio, 'alta');
  assert.equal(parseQuick('Imprimir segunda via do boleto').title, 'Imprimir segunda via do boleto');
});

test('reunião com dia, faixa de horário, etiqueta e pessoa', () => {
  const p = parseQuick('Reunião com fornecedor amanhã 14h-15h #Compras @ana', { users });
  assert.equal(p.title, 'Reunião com fornecedor');
  assert.equal(p.kind, 'reuniao');
  assert.equal(p.date, addDays(today, 1));
  assert.equal(p.start, '14:00');
  assert.equal(p.end, '15:00');
  assert.deepEqual(p.tags, ['compras']);
  assert.deepEqual(p.people, [2]);
});

test('"às" e "das ... às ..."', () => {
  let p = parseQuick('Call com cliente sexta às 9h30');
  assert.equal(p.title, 'Call com cliente');
  assert.equal(p.date, nextWd(5));
  assert.equal(p.start, '09:30');
  assert.equal(p.end, null);

  p = parseQuick('Treinamento hoje das 14h às 16h');
  assert.equal(p.title, 'Treinamento');
  assert.equal(p.date, today);
  assert.equal(p.start, '14:00');
  assert.equal(p.end, '16:00');
});

test('@ desconhecido e #número ficam no texto', () => {
  const p = parseQuick('Falar com @fulano sobre pedido #123', { users });
  assert.equal(p.title, 'Falar com @fulano sobre pedido #123');
  assert.deepEqual(p.people, []);
  assert.deepEqual(p.tags, []);
});

test('@ pelo primeiro nome', () => {
  assert.deepEqual(parseQuick('Revisar contrato @Miguel', { users }).people, [1]);
});

test('"ontem" registra algo que já venceu', () => {
  const p = parseQuick('Conferir notas fiscais ontem');
  assert.equal(p.title, 'Conferir notas fiscais');
  assert.equal(p.date, addDays(today, -1));
});

test('próxima segunda nunca é hoje', () => {
  const p = parseQuick('Planejamento próxima segunda');
  const expected = weekday(today) === 1 ? addDays(today, 7) : nextWd(1);
  assert.equal(p.date, expected);
  assert.equal(p.title, 'Planejamento');
});
