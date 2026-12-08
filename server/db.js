// Banco: libSQL (SQLite). Localmente é um arquivo (data/demandas.db); na Vercel é um banco Turso,
// escolhido pelas variáveis TURSO_DATABASE_URL e TURSO_AUTH_TOKEN. O SQL é o mesmo nos dois.
import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';

// Cada posição é uma versão do esquema. Para mudar o banco no futuro, acrescente
// um novo item no fim da lista; nunca edite os anteriores.
export const MIGRATIONS = [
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

  // v2: amigos e compartilhamento. Cada item passa a ser visto só por quem está em item_members.
  `
  CREATE TABLE friendships (
    user_a       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- sempre o menor id
    user_b       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requested_by INTEGER NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',                          -- pending | accepted
    created_at   INTEGER NOT NULL,
    accepted_at  INTEGER,
    PRIMARY KEY (user_a, user_b),
    CHECK (user_a < user_b)
  );
  CREATE INDEX friendships_b ON friendships(user_b);

  CREATE TABLE item_members (
    item_id  TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (item_id, user_id)
  );
  CREATE INDEX item_members_user ON item_members(user_id);

  -- Até a v1 todo mundo via tudo: quem já existia vira amigo de todos e continua vendo os itens antigos
  INSERT INTO friendships (user_a, user_b, requested_by, status, created_at, accepted_at)
    SELECT a.id, b.id, a.id, 'accepted', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
    FROM users a JOIN users b ON a.id < b.id;
  INSERT INTO item_members (item_id, user_id, added_at)
    SELECT i.id, u.id, i.created_at FROM items i CROSS JOIN users u;
  `,

  // v3: tentativas de login e de criar conta ficam no banco (na Vercel cada função tem a própria memória)
  `
  CREATE TABLE attempts (
    kind TEXT NOT NULL,       -- login | signup
    key  TEXT NOT NULL,       -- IP
    at   INTEGER NOT NULL
  );
  CREATE INDEX attempts_key ON attempts(kind, key, at);
  `,

  // v4: demandas com data de início e lembrete diário num horário, até o prazo
  `
  ALTER TABLE items ADD COLUMN start_date TEXT;     -- AAAA-MM-DD: quando a demanda começa
  ALTER TABLE items ADD COLUMN remind_at  TEXT;     -- HH:MM: lembrete todo dia nesse horário
  `,

  // v5: email da conta (confirmado por código) e códigos enviados por email
  `
  ALTER TABLE users ADD COLUMN email TEXT;                  -- sempre em minúsculas
  ALTER TABLE users ADD COLUMN email_verified_at INTEGER;   -- quando foi confirmado (NULL: ainda não)
  CREATE UNIQUE INDEX users_email_verified ON users(email) WHERE email_verified_at IS NOT NULL;

  CREATE TABLE email_codes (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL,                               -- verify | reset
    email      TEXT NOT NULL,                               -- para onde foi enviado
    code_hash  TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    tries      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, purpose)
  );
  `,

  // v6: notificações push (aparelhos inscritos e avisos já enviados, para não repetir)
  `
  CREATE TABLE push_subs (
    endpoint   TEXT PRIMARY KEY,                            -- endereço do serviço de push do navegador
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,                               -- chaves para cifrar a mensagem
    auth       TEXT NOT NULL,
    tz         TEXT NOT NULL DEFAULT '',                    -- fuso do aparelho (ex.: America/Sao_Paulo)
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX push_subs_user ON push_subs(user_id);

  CREATE TABLE push_sent (
    user_id INTEGER NOT NULL,
    key     TEXT NOT NULL,                                  -- mesma chave do aviso na página
    at      INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
];

// Separa um script SQL em comandos (os scripts acima não têm ";" dentro de textos)
const statements = sql => sql
  .split('\n').map(l => l.replace(/--.*$/, '')).join('\n')
  .split(';').map(s => s.trim()).filter(Boolean);

// Linhas do libSQL viram objetos simples { coluna: valor }
const plain = rs => rs.rows.map(r => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])));
const cleanArgs = args => {
  if (Array.isArray(args)) return args.map(v => (v === undefined ? null : v));
  if (args && typeof args === 'object') return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v === undefined ? null : v]));
  return [];
};

// Fila simples: no arquivo local, uma transação de escrita por vez (evita "database is locked")
class Lock {
  #tail = Promise.resolve();
  run(fn) {
    const p = this.#tail.then(fn, fn);
    this.#tail = p.then(() => {}, () => {});
    return p;
  }
}

// Interface pequena e assíncrona sobre o cliente (ou sobre uma transação aberta)
export class Db {
  constructor(conn, { local = false, lock = null, client = null } = {}) {
    this.conn = conn;
    this.local = local;
    this.lock = lock;
    this.client = client ?? conn;
  }

  async all(sql, args) { return plain(await this.conn.execute({ sql, args: cleanArgs(args) })); }
  async get(sql, args) { return (await this.all(sql, args))[0] ?? null; }
  async run(sql, args) {
    const rs = await this.conn.execute({ sql, args: cleanArgs(args) });
    return { changes: rs.rowsAffected, lastId: rs.lastInsertRowid == null ? null : Number(rs.lastInsertRowid) };
  }

  // Roda fn(dbDaTransacao) numa transação de escrita: tudo ou nada
  async tx(fn) {
    const go = async () => {
      const t = await this.client.transaction('write');
      try {
        const out = await fn(new Db(t, { local: this.local }));
        await t.commit();
        return out;
      } catch (e) {
        try { await t.rollback(); } catch { /* já encerrada */ }
        throw e;
      } finally {
        t.close();
      }
    };
    return this.lock ? this.lock.run(go) : go();
  }

  close() { this.client.close(); }
}

async function schemaVersion(db) {
  let v = 0;
  try { v = Number((await db.get('PRAGMA user_version'))?.user_version) || 0; } catch { /* sem suporte: usa a tabela meta */ }
  try {
    const r = await db.get(`SELECT value FROM meta WHERE key = 'schema_version'`);
    if (r) v = Math.max(v, Number(r.value) || 0);
  } catch { /* banco novo, ainda sem a tabela meta */ }
  return v;
}

// Configuração vinda do ambiente: Turso se houver TURSO_DATABASE_URL; senão, arquivo local
export function dbConfigFromEnv(dataDir) {
  const url = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL;
  if (url) return { url, authToken: process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN };
  if (process.env.VERCEL) {
    throw new Error('Banco não configurado: na Vercel, defina TURSO_DATABASE_URL e TURSO_AUTH_TOKEN (veja o README).');
  }
  return { file: path.join(dataDir, 'demandas.db') };
}

export async function openDb(cfg) {
  const local = !!cfg.file;
  if (local) fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
  const client = createClient(local
    ? { url: `file:${cfg.file.replace(/\\/g, '/')}`, timeout: 5000 }
    : { url: cfg.url, authToken: cfg.authToken });
  const db = new Db(client, { local, lock: local ? new Lock() : null });
  if (local) await db.run('PRAGMA journal_mode = WAL');

  for (let v = await schemaVersion(db); v < MIGRATIONS.length; v = await schemaVersion(db)) {
    const stmts = [
      ...statements(MIGRATIONS[v]),
      // a tabela meta nasce na primeira migração
      { sql: `INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, args: [String(v + 1)] },
    ];
    if (local) stmts.push(`PRAGMA user_version = ${v + 1}`);
    try {
      await client.batch(stmts, 'write');
    } catch (e) {
      // Outra instância pode ter migrado ao mesmo tempo (comum na Vercel): só falha se o banco não andou
      if ((await schemaVersion(db)) <= v) throw e;
    }
  }
  return db;
}
