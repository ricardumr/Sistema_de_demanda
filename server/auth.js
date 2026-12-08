// Senhas, sessões e os números do limite de tentativas.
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

// secure: só envia o cookie por https (na Vercel sempre; no servidor local, http comum)
export const sessionCookie = (token, maxAgeMs, secure = false) =>
  `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`;
export const clearCookie = (secure = false) => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;

// Limites de tentativas (contados no banco, ver Store.attempts)
export const LOGIN_WINDOW_MS = 15 * 60e3;
export const MAX_LOGIN_FAILS = 8;
export const SIGNUP_WINDOW_MS = 60 * 60e3;
export const MAX_SIGNUPS = 10;

// Códigos enviados por email (confirmar o email e redefinir a senha)
export const CODE_TTL_MS = 15 * 60e3;          // vale por 15 minutos
export const CODE_MAX_TRIES = 5;               // depois de 5 erros, o código deixa de valer
export const RESEND_MS = 60e3;                 // espera 1 minuto para pedir outro para o mesmo email
export const MAIL_WINDOW_MS = 60 * 60e3;
export const MAX_MAILS = 6;                    // emails por conta, por hora
export const FORGOT_WINDOW_MS = 60 * 60e3;
export const MAX_FORGOT = 10;                  // pedidos de "esqueci a senha" por aparelho, por hora
export const RESET_WINDOW_MS = 15 * 60e3;
export const MAX_RESET_FAILS = 10;             // códigos errados ao redefinir, por aparelho

export const newCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
// O banco guarda só o hash do código, amarrado à conta e ao propósito
export const codeHash = (userId, purpose, code) => crypto.createHash('sha256').update(`${userId}:${purpose}:${code}`).digest('hex');

export const normEmail = e => String(e ?? '').trim().toLowerCase();
export const validEmail = e => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);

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
