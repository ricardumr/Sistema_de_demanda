// Senhas, sessões e limite de tentativas de login.
import crypto from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const COOKIE = 'demandas_sid';
export const SESSION_MS = 60 * 864e5;          // 60 dias
export const RENEW_BELOW_MS = 30 * 864e5;      // renova quando faltar menos de 30 dias

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, SCRYPT);
  return crypto.timingSafeEqual(got, expected);
}

// Usado quando o usuário não existe, para o tempo de resposta não revelar isso
export const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));

export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* cookie malformado: ignora */ }
  }
  return out;
}

export const sessionCookie = (token, maxAgeMs) =>
  `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}`;
export const clearCookie = () => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

// ---- limite de tentativas (por IP) ----
const WINDOW_MS = 15 * 60e3;
const MAX_FAILS = 8;
const fails = new Map();

export function loginWaitMinutes(key) {
  const f = fails.get(key);
  if (!f) return 0;
  if (Date.now() - f.first > WINDOW_MS) { fails.delete(key); return 0; }
  return f.count >= MAX_FAILS ? Math.max(1, Math.ceil((f.first + WINDOW_MS - Date.now()) / 60e3)) : 0;
}
export function loginFailed(key) {
  const f = fails.get(key);
  if (!f || Date.now() - f.first > WINDOW_MS) fails.set(key, { first: Date.now(), count: 1 });
  else f.count++;
}
export const loginSucceeded = key => fails.delete(key);

export function validUsername(u) {
  return typeof u === 'string' && /^[a-z0-9._-]{2,32}$/i.test(u);
}
export function validPassword(p) {
  return typeof p === 'string' && p.length >= 6 && p.length <= 200;
}

// Senha temporária legível (para o comando de redefinir senha)
export function tempPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i++) s += alphabet[bytes[i] % alphabet.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
