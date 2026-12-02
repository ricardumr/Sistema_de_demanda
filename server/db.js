// Banco SQLite (módulo node:sqlite, embutido no Node 22.13+; não precisa instalar nada).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Cada posição é uma versão do esquema. Para mudar o banco no futuro, acrescente
// um novo item no fim da lista; nunca edite os anteriores.
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id         INTEGER PRIMARY KEY,
    username   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name       TEXT NOT NULL,
    pass_hash  TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE items (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL DEFAULT 'demanda',     -- demanda | reuniao
    title        TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'afazer',      -- afazer | andamento | aguardando | concluida
    prio         TEXT NOT NULL DEFAULT 'media',       -- alta | media | baixa
    date         TEXT,                                -- AAAA-MM-DD (prazo ou dia da reunião)
    start_time   TEXT,                                -- HH:MM
    end_time     TEXT,                                -- HH:MM
    location     TEXT NOT NULL DEFAULT '',
    requester    TEXT NOT NULL DEFAULT '',
    assignees    TEXT NOT NULL DEFAULT '[]',          -- JSON: ids de usuários
    participants TEXT NOT NULL DEFAULT '',
    tags         TEXT NOT NULL DEFAULT '[]',          -- JSON
    notes        TEXT NOT NULL DEFAULT '',
    checklist    TEXT NOT NULL DEFAULT '[]',          -- JSON: [{id, text, done}]
    recur        TEXT,                                -- JSON da regra de repetição
    skip         TEXT NOT NULL DEFAULT '[]',          -- JSON: ocorrências canceladas
    series_id    TEXT,                                -- ocorrência separada de uma série
    remind       INTEGER,                             -- minutos antes
    created_at   INTEGER NOT NULL,
    created_by   INTEGER,
    updated_at   INTEGER NOT NULL,
    updated_by   INTEGER,
    done_at      INTEGER,
    done_by      INTEGER,
    deleted_at   INTEGER
  );
  CREATE INDEX items_date ON items(date);

  CREATE TABLE notes (
    id         TEXT PRIMARY KEY,
    text       TEXT NOT NULL,
    date       TEXT,
    created_at INTEGER NOT NULL,
    created_by INTEGER,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE comments (
    id      INTEGER PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    user_id INTEGER,
    at      INTEGER NOT NULL,
    text    TEXT NOT NULL
  );
  CREATE INDEX comments_item ON comments(item_id, at);

  CREATE TABLE history (
    id      INTEGER PRIMARY KEY,
    item_id TEXT NOT NULL,
    user_id INTEGER,
    at      INTEGER NOT NULL,
    action  TEXT NOT NULL,
    detail  TEXT
  );
  CREATE INDEX history_item ON history(item_id, at);
  CREATE INDEX history_action ON history(action, at);

  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
];

export function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}
