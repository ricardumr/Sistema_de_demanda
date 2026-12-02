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
    cwd: ROOT, env: { ...process.env, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'],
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
let anaId, brunoId;

test('primeiro acesso cria a conta e depois exige login', async () => {
  let r = await ana('GET', '/api/session');
  assert.equal(r.status, 401);
  assert.equal(r.data.setup, true);

  r = await ana('POST', '/api/setup', { name: 'Ana Souza', username: 'Ana', password: 'segredo1' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'ana');
  anaId = r.data.user.id;

  r = await bruno('POST', '/api/setup', { name: 'Intruso', username: 'x1', password: 'segredo1' });
  assert.equal(r.status, 403, 'setup só funciona com o banco vazio');

  r = await ana('POST', '/api/users', { name: 'Bruno Lima', username: 'bruno', password: 'outrasenha' });
  assert.equal(r.status, 200);
  brunoId = r.data.user.id;

  r = await bruno('GET', '/api/data');
  assert.equal(r.status, 401);
  r = await bruno('POST', '/api/login', { username: 'bruno', password: 'errada' });
  assert.equal(r.status, 401);
  r = await bruno('POST', '/api/login', { username: 'BRUNO', password: 'outrasenha' });
  assert.equal(r.status, 200);
  r = await bruno('GET', '/api/data');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.users.map(u => u.name), ['Ana Souza', 'Bruno Lima']);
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
    title: '  Relatório mensal  ', date: '2026-02-30', start: '25:00', prio: 'xx',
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
  r = await ana('GET', `/api/items/${it.id}/activity`);
  const upd = r.data.history.find(h => h.action === 'update');
  assert.deepEqual(upd.detail.date, [null, '2026-12-10']);
  assert.equal(upd.userId, brunoId);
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
    kind: 'reuniao', title: 'Daily', date: '2026-12-07', start: '09:00', end: '09:15',
    recur: { freq: 'weekly', interval: 1, days: [1, 2, 3, 4, 5] },
  });
  const series = r.data.item;
  r = await ana('POST', `/api/items/${series.id}/detach`, { date: '2026-12-09', fields: { start: '10:00', end: '10:30', notes: 'Ata do dia 9' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.series.skip, ['2026-12-09']);
  assert.equal(r.data.item.date, '2026-12-09');
  assert.equal(r.data.item.start, '10:00');
  assert.equal(r.data.item.recur, null);
  assert.equal(r.data.item.seriesId, series.id);
  assert.equal(r.data.item.title, 'Daily');
});

test('excluir, restaurar e comentários', async () => {
  let r = await ana('POST', '/api/items', { title: 'Temporária' });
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
