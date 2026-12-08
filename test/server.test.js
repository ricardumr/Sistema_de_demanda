// Teste de ponta a ponta da API: sobe o servidor com um banco temporário.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addDays, localToday, weekday } from '../public/js/recur.js';

const ROOT = path.resolve(import.meta.dirname, '..');
let proc, base, dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demandas-test-'));
  proc = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, SMTP_HOST: '', MAIL_TRANSPORT: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', d => {
      out += d;
      const m = out.match(/http:\/\/localhost:(\d+)/);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    proc.stderr.on('data', d => { out += d; });
    proc.on('exit', code => reject(new Error(`servidor saiu (${code}): ${out}`)));
  });
});

after(() => {
  proc?.kill();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows pode segurar o arquivo por um instante */ }
});

// Cliente simples com cookie
function client() {
  let cookie = '';
  return async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}

const ana = client();
const bruno = client();
const carla = client();
let anaId, brunoId, carlaId;

test('cada pessoa cria a própria conta e depois entra com login', async () => {
  let r = await ana('GET', '/api/session');
  assert.equal(r.status, 401);
  assert.equal(r.data.setup, true);

  r = await ana('POST', '/api/signup', { name: 'Ana Souza', username: 'Ana', email: 'Ana@Exemplo.com', password: 'segredo1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'ana');
  assert.equal(r.data.user.email, 'ana@exemplo.com', 'email guardado em minúsculas');
  assert.equal(r.data.mail, false, 'sem envio de email configurado, a confirmação fica desligada');
  anaId = r.data.user.id;

  r = await bruno('POST', '/api/signup', { name: 'Outra Ana', username: 'ANA', email: 'outra@exemplo.com', password: 'segredo1' });
  assert.equal(r.status, 409, 'usuário repetido (sem diferença de maiúsculas)');

  r = await bruno('POST', '/api/signup', { name: 'Bruno Lima', username: 'bruno', email: 'bruno@exemplo.com', password: 'outrasenha' });
  assert.equal(r.status, 200);
  brunoId = r.data.user.id;
  r = await carla('POST', '/api/signup', { name: 'Carla Dias', username: 'carla', email: 'carla@exemplo.com', password: 'senha123' });
  carlaId = r.data.user.id;

  r = await bruno('POST', '/api/logout', {});
  r = await bruno('GET', '/api/data');
  assert.equal(r.status, 401);
  r = await bruno('POST', '/api/login', { username: 'bruno', password: 'errada' });
  assert.equal(r.status, 401);
  r = await bruno('POST', '/api/login', { username: 'BRUNO', password: 'outrasenha' });
  assert.equal(r.status, 200);
  r = await bruno('GET', '/api/data');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.users.map(u => u.name), ['Bruno Lima'], 'sem amigos, só vê a si mesmo');
});

test('pedido de amizade: enviar, aceitar, recusar e desfazer', async () => {
  let r = await ana('POST', '/api/friends', { username: 'ninguem' });
  assert.equal(r.status, 404);
  r = await ana('POST', '/api/friends', { username: 'ana' });
  assert.equal(r.status, 400, 'não pode adicionar a si mesma');

  r = await ana('POST', '/api/friends', { username: '@Bruno' });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'pending');
  r = await ana('POST', '/api/friends', { username: 'bruno' });
  assert.equal(r.status, 409, 'pedido repetido');

  r = await bruno('GET', '/api/data');
  assert.deepEqual(r.data.requests.incoming.map(u => u.id), [anaId]);
  assert.deepEqual(r.data.friends, []);
  r = await ana('GET', '/api/data');
  assert.deepEqual(r.data.requests.outgoing.map(u => u.id), [brunoId]);

  r = await ana('POST', `/api/friends/${brunoId}/accept`, {});
  assert.equal(r.status, 404, 'quem pediu não aceita o próprio pedido');
  r = await bruno('POST', `/api/friends/${anaId}/accept`, {});
  assert.equal(r.status, 200);
  r = await ana('GET', '/api/data');
  assert.deepEqual(r.data.friends.map(u => u.id), [brunoId]);
  assert.deepEqual(r.data.requests, { incoming: [], outgoing: [] });

  // Carla pede, Ana recusa
  r = await carla('POST', '/api/friends', { username: 'ana' });
  r = await ana('DELETE', `/api/friends/${carlaId}`, {});
  assert.equal(r.status, 200);
  r = await carla('GET', '/api/data');
  assert.deepEqual(r.data.requests.outgoing, []);

  // Pedido cruzado vira amizade na hora
  r = await carla('POST', '/api/friends', { username: 'bruno' });
  r = await bruno('POST', '/api/friends', { username: 'carla' });
  assert.equal(r.data.status, 'accepted');
});

test('demanda compartilhada aparece para os dois; a não compartilhada, só para quem criou', async () => {
  let r = await ana('POST', '/api/items', { title: 'Orçamento da loja', members: [brunoId, carlaId], assignees: [brunoId, carlaId] });
  const shared = r.data.item;
  assert.deepEqual(shared.members, [anaId, brunoId], 'Carla não é amiga da Ana: fica de fora');
  assert.deepEqual(shared.assignees, [brunoId], 'responsável precisa ser membro');
  assert.equal(shared.createdBy, anaId);

  r = await ana('POST', '/api/items', { title: 'Só minha' });
  const mine = r.data.item;
  assert.deepEqual(mine.members, [anaId]);

  r = await bruno('GET', '/api/data');
  const ids = r.data.items.map(i => i.id);
  assert.ok(ids.includes(shared.id));
  assert.ok(!ids.includes(mine.id));
  r = await carla('GET', '/api/data');
  assert.ok(!r.data.items.some(i => i.id === shared.id));

  // Quem não é membro não lê, não edita, não comenta
  r = await carla('PATCH', `/api/items/${mine.id}`, { title: 'invadido' });
  assert.equal(r.status, 404);
  r = await carla('GET', `/api/items/${shared.id}/activity`);
  assert.equal(r.status, 404);
  r = await carla('POST', `/api/items/${shared.id}/comments`, { text: 'oi' });
  assert.equal(r.status, 404);

  // Membro edita e comenta; mudança vale para os dois
  r = await bruno('PATCH', `/api/items/${shared.id}`, { status: 'andamento', notes: 'Levar portfólio' });
  assert.equal(r.status, 200);
  r = await ana('GET', '/api/data');
  assert.equal(r.data.items.find(i => i.id === shared.id).notes, 'Levar portfólio');

  // Só quem criou muda o compartilhamento e exclui
  r = await bruno('PATCH', `/api/items/${shared.id}`, { members: [] });
  assert.equal(r.status, 403);
  r = await bruno('DELETE', `/api/items/${shared.id}`, {});
  assert.equal(r.status, 403);
  r = await ana('POST', `/api/items/${shared.id}/leave`, {});
  assert.equal(r.status, 400, 'quem criou não sai, exclui');

  // Ana tira o Bruno: ele deixa de ver e sai dos responsáveis
  r = await ana('PATCH', `/api/items/${mine.id}`, { members: [anaId, brunoId] });
  assert.deepEqual(r.data.item.members, [anaId, brunoId]);
  r = await ana('PATCH', `/api/items/${mine.id}`, { members: [anaId], assignees: [brunoId] });
  assert.deepEqual(r.data.item.members, [anaId]);
  assert.deepEqual(r.data.item.assignees, []);
  r = await bruno('GET', '/api/data');
  assert.ok(!r.data.items.some(i => i.id === mine.id));

  // Bruno sai da compartilhada por conta própria
  r = await bruno('POST', `/api/items/${shared.id}/leave`, {});
  assert.equal(r.status, 200);
  r = await bruno('GET', '/api/data');
  assert.ok(!r.data.items.some(i => i.id === shared.id));
  r = await ana('GET', '/api/data');
  const after = r.data.items.find(i => i.id === shared.id);
  assert.deepEqual(after.members, [anaId]);
  assert.deepEqual(after.assignees, []);
  r = await ana('GET', `/api/items/${shared.id}/activity`);
  assert.ok(r.data.history.some(h => h.action === 'leave' && h.userId === brunoId));
});

test('desfazer amizade não tira ninguém dos itens já compartilhados', async () => {
  let r = await bruno('POST', '/api/items', { title: 'Projeto com Carla', members: [carlaId] });
  const id = r.data.item.id;
  r = await carla('DELETE', `/api/friends/${brunoId}`, {});
  assert.equal(r.status, 200);
  r = await carla('GET', '/api/data');
  assert.ok(r.data.items.some(i => i.id === id));
  assert.ok(r.data.users.some(u => u.id === brunoId), 'continua vendo o nome de quem divide o item');
  // Bruno ainda consegue manter a Carla (já era membro), mas não adicionar quem não é amigo
  r = await bruno('PATCH', `/api/items/${id}`, { members: [carlaId, anaId] });
  assert.deepEqual(r.data.item.members, [brunoId, carlaId, anaId]);
  r = await bruno('PATCH', `/api/items/${id}`, { members: [] });
  assert.deepEqual(r.data.item.members, [brunoId]);
});

test('proteções: JSON obrigatório e outra origem bloqueada', async () => {
  let r = await fetch(base + '/api/items', { method: 'POST', body: 'title=x' });
  assert.equal(r.status, 415);
  r = await ana('POST', '/api/items', { title: 'x' }, { origin: 'http://site-malicioso.com' });
  assert.equal(r.status, 403);
  r = await fetch(base + '/../server.js');
  assert.notEqual(r.status, 200);
});

test('cria, valida e edita demanda com histórico', async () => {
  let r = await ana('POST', '/api/items', {
    title: '  Relatório mensal  ', date: '2026-02-30', start: '25:00', prio: 'xx', members: [brunoId],
    assignees: [anaId, 999], tags: ['#Financeiro', 'financeiro', ''], checklist: [{ text: 'Coletar dados' }, { text: '  ' }],
  });
  assert.equal(r.status, 200);
  const it = r.data.item;
  assert.equal(it.title, 'Relatório mensal');
  assert.equal(it.date, null, 'data inválida vira vazia');
  assert.equal(it.start, null);
  assert.equal(it.prio, 'media');
  assert.deepEqual(it.assignees, [anaId]);
  assert.deepEqual(it.tags, ['financeiro']);
  assert.equal(it.checklist.length, 1);

  r = await bruno('PATCH', `/api/items/${it.id}`, { date: '2026-12-10', status: 'andamento', assignees: [brunoId] });
  assert.equal(r.data.item.status, 'andamento');
  assert.deepEqual(r.data.item.assignees, [brunoId]);
  r = await ana('GET', `/api/items/${it.id}/activity`);
  const upd = r.data.history.find(h => h.action === 'update');
  assert.deepEqual(upd.detail.date, [null, '2026-12-10']);
  assert.equal(upd.userId, brunoId);
});

test('demanda com data de início e lembrete diário', async () => {
  let r = await ana('POST', '/api/items', {
    title: 'Proposta do cliente', startDate: '2026-12-01', date: '2026-12-20', remindAt: '08:30', remind: 1440,
  });
  assert.equal(r.status, 200);
  let it = r.data.item;
  assert.equal(it.startDate, '2026-12-01');
  assert.equal(it.remindAt, '08:30');
  assert.equal(it.remind, null, 'um tipo de lembrete por vez: o diário vale');

  r = await ana('GET', '/api/data');
  assert.equal(r.data.items.find(i => i.id === it.id).remindAt, '08:30', 'volta na lista');

  r = await ana('PATCH', `/api/items/${it.id}`, { startDate: '2026-13-01', remindAt: '9h' });
  assert.equal(r.data.item.startDate, null, 'data inválida vira vazia');
  assert.equal(r.data.item.remindAt, null, 'horário inválido vira vazio');

  r = await ana('PATCH', `/api/items/${it.id}`, { startDate: '2026-12-25', remindAt: '09:00' });
  assert.equal(r.data.item.startDate, '2026-12-20', 'início nunca fica depois do prazo');
  r = await ana('GET', `/api/items/${it.id}/activity`);
  const last = r.data.history.filter(h => h.action === 'update').at(-1);
  assert.deepEqual(last.detail.remindAt, [null, '09:00']);
  assert.deepEqual(last.detail.startDate, [null, '2026-12-20']);

  r = await ana('PATCH', `/api/items/${it.id}`, { date: null });
  assert.equal(r.data.item.startDate, null, 'sem prazo não há início');
  assert.equal(r.data.item.remindAt, null, 'nem lembrete diário');

  r = await ana('POST', '/api/items', { kind: 'reuniao', title: 'Alinhamento', startDate: '2026-12-01', date: '2026-12-05', remindAt: '09:00' });
  assert.equal(r.data.item.startDate, null, 'reunião não tem data de início');
  assert.equal(r.data.item.remindAt, null);

  // Demanda que se repete: ao concluir, a data de início anda junto, mantendo a distância até o prazo
  const t = localToday();
  const due = addDays(t, -7);
  r = await ana('POST', '/api/items', {
    title: 'Fechamento semanal', startDate: addDays(due, -3), date: due, remindAt: '09:00', recur: { freq: 'weekly', interval: 1 },
  });
  it = r.data.item;
  r = await ana('PATCH', `/api/items/${it.id}`, { status: 'concluida' });
  const next = r.data.item;
  assert.ok(next.date >= t, `próximo prazo ${next.date} a partir de hoje`);
  assert.equal(next.startDate, addDays(next.date, -3));
  assert.equal(next.remindAt, '09:00');
  assert.equal(r.data.prev.startDate, addDays(due, -3));
  r = await ana('POST', `/api/items/${it.id}/undo-done`, { prev: r.data.prev });
  assert.equal(r.data.item.date, due);
  assert.equal(r.data.item.startDate, addDays(due, -3), 'desfazer volta a data de início');
});

test('concluir demanda que se repete avança para a próxima e o desfazer volta', async () => {
  const t = localToday();
  const start = addDays(t, -14);     // começou há duas semanas, toda semana: está atrasada
  let r = await ana('POST', '/api/items', {
    title: 'Enviar ponto', date: start, recur: { freq: 'weekly', interval: 1 },
    checklist: [{ text: 'Conferir', done: true }],
  });
  const id = r.data.item.id;

  r = await ana('PATCH', `/api/items/${id}`, { status: 'concluida' });
  const next = r.data.item;
  assert.equal(next.status, 'afazer');
  assert.equal(weekday(next.date), weekday(start));
  assert.ok(next.date >= t && next.date <= addDays(t, 6), `próxima ocorrência ${next.date} deve ser a partir de hoje`);
  assert.equal(next.checklist[0].done, false, 'checklist zera na próxima ocorrência');
  assert.equal(r.data.prev.date, start);

  r = await ana('GET', '/api/data');
  assert.ok(r.data.completions.some(c => c.itemId === id && c.date === start));

  r = await ana('POST', `/api/items/${id}/undo-done`, { prev: { status: 'afazer', date: start, checklist: [{ text: 'Conferir', done: true }] } });
  assert.equal(r.data.item.date, start);
  r = await ana('GET', '/api/data');
  assert.ok(!r.data.completions.some(c => c.itemId === id), 'desfazer apaga o registro de conclusão');
});

test('reunião: editar só uma ocorrência separa da série', async () => {
  let r = await ana('POST', '/api/items', {
    kind: 'reuniao', title: 'Daily', date: '2026-12-07', start: '09:00', end: '09:15', members: [brunoId],
    recur: { freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] },
  });
  const series = r.data.item;
  r = await bruno('POST', `/api/items/${series.id}/detach`, { date: '2026-12-09', fields: { start: '10:00', end: '10:30', notes: 'Ata do dia 9' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.series.skip, ['2026-12-09']);
  assert.equal(r.data.item.date, '2026-12-09');
  assert.equal(r.data.item.start, '10:00');
  assert.equal(r.data.item.recur, null);
  assert.equal(r.data.item.seriesId, series.id);
  assert.equal(r.data.item.title, 'Daily');
  assert.equal(r.data.item.createdBy, anaId, 'a ocorrência separada continua de quem criou a série');
  assert.deepEqual(r.data.item.members, [anaId, brunoId]);
});

test('excluir, restaurar e comentários', async () => {
  let r = await ana('POST', '/api/items', { title: 'Temporária', members: [brunoId] });
  const id = r.data.item.id;
  r = await ana('DELETE', `/api/items/${id}`, {});
  assert.equal(r.status, 200);
  r = await ana('GET', '/api/data');
  assert.ok(!r.data.items.some(i => i.id === id));
  r = await ana('POST', `/api/items/${id}/restore`, {});
  assert.equal(r.data.item.id, id);

  r = await bruno('POST', `/api/items/${id}/comments`, { text: 'Liguei e ficou para amanhã' });
  const cid = r.data.comment.id;
  r = await ana('DELETE', `/api/comments/${cid}`, {});
  assert.equal(r.status, 403, 'só quem escreveu apaga');
  r = await bruno('DELETE', `/api/comments/${cid}`, {});
  assert.equal(r.status, 200);
});

test('importa o backup da versão antiga (só navegador)', async () => {
  const old = {
    app: 'demandas', version: 2,
    tasks: [
      { id: 'old-task-1', title: 'Pagar boleto', due: '2026-12-15', prio: 'alta', notes: 'banco X', done: false, created: 1700000000000 },
      { id: 'old-task-2', title: 'Antiga feita', due: null, prio: 'baixa', notes: '', done: true, created: 1700000000000, doneAt: 1700000500000 },
    ],
    notes: [{ id: 'old-note-1', date: null, text: 'Ideia solta', created: 1700000000000, updated: 1700000000000 }],
  };
  let r = await ana('POST', '/api/import', old);
  assert.deepEqual(r.data, { items: 2, notes: 1 });
  r = await ana('POST', '/api/import', old);   // reimportar não duplica
  r = await ana('GET', '/api/data');
  const imported = r.data.items.filter(i => i.id.startsWith('old-task'));
  assert.equal(imported.length, 2);
  const a = imported.find(i => i.id === 'old-task-1');
  assert.equal(a.date, '2026-12-15');
  assert.equal(a.prio, 'alta');
  assert.equal(a.createdAt, 1700000000000);
  assert.equal(imported.find(i => i.id === 'old-task-2').status, 'concluida');
  assert.equal(r.data.notes.filter(n => n.id === 'old-note-1').length, 1);

  r = await carla('GET', '/api/data');
  assert.ok(!r.data.items.some(i => i.id.startsWith('old-task')), 'importado é só de quem importou');
  assert.ok(!r.data.notes.some(n => n.id === 'old-note-1'), 'anotação solta é só de quem escreveu');
  r = await carla('POST', '/api/import', { items: [{ id: 'old-task-1', title: 'Sobrescrever' }] });
  assert.deepEqual(r.data, { items: 1, notes: 0 });
  r = await ana('GET', '/api/data');
  assert.equal(r.data.items.find(i => i.id === 'old-task-1').title, 'Pagar boleto', 'item de outra pessoa não é tocado');
  r = await carla('PATCH', '/api/notes/old-note-1', { text: 'x' });
  assert.equal(r.status, 404);
});

test('troca de senha exige a senha atual e logout encerra a sessão', async () => {
  let r = await bruno('PATCH', '/api/me', { currentPassword: 'errada', newPassword: 'novasenha' });
  assert.equal(r.status, 400);
  r = await bruno('PATCH', '/api/me', { currentPassword: 'outrasenha', newPassword: 'novasenha', name: 'Bruno L.' });
  assert.equal(r.data.user.name, 'Bruno L.');
  r = await bruno('POST', '/api/logout', {});
  r = await bruno('GET', '/api/data');
  assert.equal(r.status, 401);
  r = await bruno('POST', '/api/login', { username: 'bruno', password: 'novasenha' });
  assert.equal(r.status, 200);
});

test('site e cabeçalhos de segurança', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await r.text(), /<html lang="pt-BR">/);
});
