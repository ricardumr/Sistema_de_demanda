// Migração do banco: quem já usava a versão sem amigos continua vendo tudo o que via.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, MIGRATIONS } from '../server/db.js';
import { Store } from '../server/store.js';

test('v1 → atual: usuários antigos viram amigos e todos os itens ficam compartilhados', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demandas-mig-'));
  const file = path.join(dir, 'demandas.db');
  try {
    // Banco no formato antigo (só a primeira migração), com dois usuários e dois itens
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]);
    old.exec('PRAGMA user_version = 1');
    old.exec(`INSERT INTO users (id, username, name, pass_hash, created_at) VALUES
      (1, 'ana', 'Ana', 'x', 1), (2, 'bruno', 'Bruno', 'x', 1)`);
    old.exec(`INSERT INTO items (id, title, created_at, created_by, updated_at) VALUES
      ('item-da-ana', 'Da Ana', 10, 1, 10), ('item-do-bruno', 'Do Bruno', 20, 2, 20)`);
    old.exec(`INSERT INTO notes (id, text, created_at, created_by, updated_at) VALUES ('nota-1', 'oi', 1, 1, 1)`);
    old.close();

    const db = await openDb({ file });
    const store = new Store(db);
    assert.equal((await db.get('PRAGMA user_version')).user_version, MIGRATIONS.length);
    assert.equal((await db.get(`SELECT value FROM meta WHERE key = 'schema_version'`)).value, String(MIGRATIONS.length));
    assert.deepEqual([...await store.friendIds(1)], [2]);
    for (const uid of [1, 2]) {
      const items = await store.listItems(uid);
      assert.deepEqual(items.map(i => i.id).sort(), ['item-da-ana', 'item-do-bruno']);
      assert.deepEqual(items.find(i => i.id === 'item-do-bruno').members.sort(), [1, 2]);
    }
    assert.equal((await store.getItem('item-do-bruno')).createdBy, 2, 'dono continua quem criou');
    assert.equal((await store.listNotes(1)).length, 1);
    assert.equal((await store.listNotes(2)).length, 0, 'anotação solta passa a ser só de quem escreveu');
    db.close();

    // Reabrir não roda as migrações de novo
    const again = await openDb({ file });
    assert.equal((await new Store(again).listItems(1)).length, 2);
    again.close();
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows pode segurar o arquivo por um instante */ }
  }
});
