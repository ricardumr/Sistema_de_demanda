// Envio de emails (código para confirmar o email e para redefinir a senha) por SMTP.
// Serve Gmail (com senha de app), Outlook, Brevo, Resend ou qualquer serviço com SMTP.
// Variáveis: SMTP_HOST, SMTP_PORT (465 ou 587), SMTP_USER, SMTP_PASS e, opcional, MAIL_FROM.
// MAIL_TRANSPORT=console não envia nada: mostra o email no terminal (para testes).
import nodemailer from 'nodemailer';
import { CODE_TTL_MS } from './auth.js';

export function mailMode() {
  if (process.env.MAIL_TRANSPORT === 'console') return 'console';
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return 'smtp';
  return null;
}
// Sem envio configurado, a confirmação de email fica desligada (senão ninguém conseguiria entrar)
export const mailEnabled = () => mailMode() !== null;

let transport = null;
function getTransport() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 465;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,          // 465: TLS direto; 587: começa sem e troca para TLS (STARTTLS)
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    });
  }
  return transport;
}

export async function sendMail({ to, subject, text, html }) {
  const mode = mailMode();
  if (mode === 'console') {
    console.log(`[email] para: ${to} | assunto: ${subject}\n${text}\n[/email]`);
    return;
  }
  if (!mode) throw new Error('Envio de email não configurado (defina SMTP_HOST, SMTP_USER e SMTP_PASS).');
  const from = process.env.MAIL_FROM || `Demandas <${process.env.SMTP_USER}>`;
  await getTransport().sendMail({ from, to, subject, text, html });
}

/* ---------------- textos ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MINUTES = Math.round(CODE_TTL_MS / 60e3);

function layout(paragraphs, code, footer) {
  const p = t => `<p style="margin:0 0 14px;font-size:15px;line-height:1.5;color:#1a1e29">${t}</p>`;
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;background:#f5f6fa;font-family:Segoe UI,Arial,sans-serif">
<div style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #e2e5ee;border-radius:12px;padding:28px 24px">
<p style="margin:0 0 18px;font-size:18px;font-weight:700;color:#4f46e5">Demandas</p>
${paragraphs.map(p).join('')}
<p style="margin:6px 0 20px;font-size:32px;font-weight:700;letter-spacing:8px;font-family:Consolas,Menlo,monospace;color:#1a1e29">${code}</p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#6b7280">${footer}</p>
</div></body></html>`;
}

export function verifyMessage(user, email, code) {
  const first = user.name.split(/\s+/)[0];
  return {
    to: email,
    subject: `${code} é o seu código de confirmação`,
    text: `Olá, ${first}!\n\nSeu código para confirmar o email no Demandas é:\n\n${code}\n\n`
      + `Ele vale por ${MINUTES} minutos. Se não foi você que pediu, pode ignorar este email.`,
    html: layout([`Olá, ${esc(first)}!`, 'Seu código para confirmar o email no Demandas é:'], code,
      `Ele vale por ${MINUTES} minutos. Se não foi você que pediu, pode ignorar este email.`),
  };
}

export function resetMessage(user, code) {
  const first = user.name.split(/\s+/)[0];
  return {
    to: user.email,
    subject: `${code} é o seu código para redefinir a senha`,
    text: `Olá, ${first}!\n\nRecebemos um pedido para redefinir a senha da sua conta (${user.username}) no Demandas. Use este código:\n\n${code}\n\n`
      + `Ele vale por ${MINUTES} minutos. Se não foi você, ignore este email: sua senha continua a mesma.`,
    html: layout([`Olá, ${esc(first)}!`, `Recebemos um pedido para redefinir a senha da sua conta (<b>${esc(user.username)}</b>) no Demandas. Use este código:`], code,
      `Ele vale por ${MINUTES} minutos. Se não foi você, ignore este email: sua senha continua a mesma.`),
  };
}
