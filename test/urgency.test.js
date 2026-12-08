// Lembrete diário: níveis de urgência, prioridade que sobe e horários em que toca.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urgency, effPrio, dailySlots, attentionDays, describeDaily, urgencyLabel } from '../public/js/urgency.js';

// Começa em 01/12, prazo em 20/12 (19 dias), lembrete às 9h
const base = { kind: 'demanda', status: 'afazer', prio: 'baixa', date: '2026-12-20', startDate: '2026-12-01', remindAt: '09:00' };

test('o nível sobe conforme o prazo chega', () => {
  assert.equal(attentionDays(base), 5, '1/4 de 19 dias ≈ 5');
  assert.deepEqual(urgency(base, '2026-12-01'), { level: 0, left: 19 });
  assert.equal(urgency(base, '2026-12-14').level, 0);
  assert.equal(urgency(base, '2026-12-15').level, 1, 'faltam 5: atenção');
  assert.equal(urgency(base, '2026-12-18').level, 1);
  assert.equal(urgency(base, '2026-12-19').level, 2, 'véspera: urgente');
  assert.equal(urgency(base, '2026-12-20').level, 2, 'dia do prazo: urgente');
  assert.deepEqual(urgency(base, '2026-12-22'), { level: 3, left: -2 });
});

test('a atenção começa entre 2 e 7 dias antes; sem data de início, 3', () => {
  assert.equal(attentionDays({ ...base, startDate: null }), 3);
  assert.equal(attentionDays({ ...base, startDate: '2026-12-18' }), 2);
  assert.equal(attentionDays({ ...base, startDate: '2026-10-01' }), 7);
});

test('sem lembrete diário, concluída, reunião ou sem prazo: não se aplica', () => {
  assert.equal(urgency({ ...base, remindAt: null }, '2026-12-19'), null);
  assert.equal(urgency({ ...base, status: 'concluida' }, '2026-12-19'), null);
  assert.equal(urgency({ ...base, kind: 'reuniao' }, '2026-12-19'), null);
  assert.equal(urgency({ ...base, date: null }, '2026-12-19'), null);
});

test('a prioridade sobe um nível na atenção e vira alta no fim', () => {
  assert.equal(effPrio(base, '2026-12-10'), 'baixa');
  assert.equal(effPrio(base, '2026-12-16'), 'media');
  assert.equal(effPrio({ ...base, prio: 'media' }, '2026-12-16'), 'alta');
  assert.equal(effPrio(base, '2026-12-19'), 'alta');
  assert.equal(effPrio(base, '2026-12-25'), 'alta');
  assert.equal(effPrio({ ...base, remindAt: null }, '2026-12-19'), 'baixa', 'sem lembrete diário vale a definida');
  assert.equal(effPrio({ ...base, status: 'concluida' }, '2026-12-19'), 'baixa');
});

test('toca uma vez por dia; no dia do prazo e atrasada, a cada 3 horas até as 22h', () => {
  assert.deepEqual(dailySlots(base, '2026-11-30'), [], 'antes da data de início não toca');
  assert.deepEqual(dailySlots(base, '2026-12-01'), [540]);
  assert.deepEqual(dailySlots(base, '2026-12-19'), [540]);
  assert.deepEqual(dailySlots(base, '2026-12-20'), [540, 720, 900, 1080, 1260]);
  assert.deepEqual(dailySlots(base, '2026-12-23'), [540, 720, 900, 1080, 1260]);
  assert.deepEqual(dailySlots({ ...base, remindAt: '21:30' }, '2026-12-20'), [1290]);
  assert.deepEqual(dailySlots({ ...base, startDate: null }, '2026-11-01'), [540], 'sem início: todo dia até o prazo');
  assert.deepEqual(dailySlots({ ...base, status: 'concluida' }, '2026-12-20'), []);
});

test('textos do aviso e da explicação no formulário', () => {
  assert.equal(urgencyLabel({ left: 5 }), 'Faltam 5 dias');
  assert.equal(urgencyLabel({ left: 1 }), 'Prazo amanhã');
  assert.equal(urgencyLabel({ left: 0 }), 'Prazo hoje');
  assert.equal(urgencyLabel({ left: -1 }), 'Atrasada há 1 dia');
  assert.equal(urgencyLabel({ left: -3 }), 'Atrasada há 3 dias');

  const d = describeDaily(base);
  assert.match(d, /todo dia às 09:00 de 01\/12 até o prazo \(20\/12\)/);
  assert.match(d, /A partir de 15\/12 fica laranja/);
  assert.match(d, /a partir de 19\/12, vermelho e prioridade alta/);
  assert.match(d, /repete a cada 3 horas/);
  assert.match(describeDaily({ ...base, startDate: '2026-12-18' }), /^Toca .* Já começa laranja/);
  assert.match(describeDaily({ ...base, startDate: '2026-12-19' }), /Já começa vermelho/);
  assert.match(describeDaily({ ...base, date: null }), /Escolha a data de fim/);
  assert.equal(describeDaily({ ...base, remindAt: null }), '');
});
