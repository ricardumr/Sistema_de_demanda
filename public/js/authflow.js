// Telas antes de entrar no sistema: "esqueci a senha" e confirmação do email por código.
// O app.js entrega as ações de entrar, voltar ao login e sair (initAuthFlows).
import { $, esc } from './util.js';
import { api } from './api.js';

let cb = { onLoggedIn: () => {}, showLogin: () => {}, logout: () => {} };
let fg = { step: 1, login: '' };   // esqueci a senha
let vf = null;                    // confirmação: { info, mode: 'email' | 'send' | 'code' }
let working = false;

function show(form) {
  $('#boot').hidden = true;
  $('#app').hidden = true;
  $('#auth').hidden = false;
  for (const f of ['#authForm', '#forgotForm', '#verifyForm']) $(f).hidden = f !== form;
}

// Só números, no máximo 6
const digitsOnly = el => el.addEventListener('input', () => { el.value = el.value.replace(/\D/g, '').slice(0, 6); });

async function run(btn, errEl, fn) {
  if (working) return;
  working = true;
  btn.disabled = true;
  errEl.textContent = '';
  try { await fn(); } catch (e) { errEl.textContent = e.message; } finally { working = false; btn.disabled = false; }
}

/* =========================================================
 *  Esqueci a senha
 * ======================================================= */
export function showForgot(prefill = '') {
  fg = { step: 1, login: '' };
  show('#forgotForm');
  $('#forgotLogin').value = prefill.includes('@') || /^[a-z0-9._-]{2,32}$/i.test(prefill) ? prefill : '';
  renderForgot();
  $('#forgotLogin').focus();
}

function renderForgot(info = '') {
  const two = fg.step === 2;
  $('#forgotIntro').textContent = two
    ? 'Se a conta existir e tiver email confirmado, enviamos um código para ele. Digite o código e a nova senha.'
    : 'Informe seu usuário ou email. Vamos enviar um código para o email confirmado da conta.';
  $('#forgotLoginField').hidden = two;
  $('#forgotStep2').hidden = !two;
  $('#forgotResend').hidden = !two;
  $('#forgotSubmit').textContent = two ? 'Salvar nova senha e entrar' : 'Enviar código';
  $('#forgotError').textContent = '';
  $('#forgotInfo').textContent = info;
}

async function forgotSubmit() {
  const err = $('#forgotError');
  if (fg.step === 1) {
    const login = $('#forgotLogin').value.trim();
    if (!login) throw new Error('Informe seu usuário ou email.');
    await api('POST', '/api/password/forgot', { login });
    fg = { step: 2, login };
    for (const id of ['#forgotCode', '#forgotPass', '#forgotPass2']) $(id).value = '';
    renderForgot();
    $('#forgotCode').focus();
    return;
  }
  const code = $('#forgotCode').value;
  const pass = $('#forgotPass').value;
  if (code.length !== 6) { $('#forgotCode').focus(); throw new Error('Digite os 6 números do código.'); }
  if (pass.length < 6) { $('#forgotPass').focus(); throw new Error('A nova senha precisa ter pelo menos 6 caracteres.'); }
  if (pass !== $('#forgotPass2').value) { $('#forgotPass2').focus(); throw new Error('As duas senhas não são iguais.'); }
  const r = await api('POST', '/api/password/reset', { login: fg.login, code, password: pass });
  for (const id of ['#forgotCode', '#forgotPass', '#forgotPass2']) $(id).value = '';
  err.textContent = '';
  cb.onLoggedIn(r, 'Senha trocada. Os outros aparelhos vão pedir login de novo.');
}

/* =========================================================
 *  Confirmação do email
 *  email: digitar o email · send: tem email, falta enviar o código · code: digitar o código
 * ======================================================= */
const target = () => vf.info.codeEmail || vf.info.user.email;

// send: envia o primeiro código sozinho (logo depois de criar a conta ou de entrar)
export function showVerify(info, { send = false } = {}) {
  vf = { info, mode: !info.user.email ? 'email' : info.codePending ? 'code' : 'send' };
  show('#verifyForm');
  $('#verifyCode').value = '';
  $('#verifyEmail').value = '';
  renderVerify();
  if (send && vf.mode === 'send') sendCode();
}

function renderVerify(info = '') {
  const { mode } = vf;
  const email = esc(target() || '');
  $('#verifyIntro').innerHTML = mode === 'email'
    ? (vf.info.user.email
      ? 'Digite o email que você quer usar. Vamos enviar um código para ele.'
      : 'Para continuar, cadastre seu email. Ele serve para recuperar a senha se você esquecer.')
    : mode === 'send'
      ? `Vamos enviar um código de 6 números para <b>${email}</b>.`
      : `Enviamos um código de 6 números para <b>${email}</b>. Se não chegar em alguns minutos, confira o spam.`;
  $('#verifyEmailField').hidden = mode !== 'email';
  $('#verifyCodeField').hidden = mode !== 'code';
  $('#verifyResend').hidden = mode !== 'code';
  $('#verifyChange').hidden = mode === 'email' && !vf.info.user.email;
  $('#verifyChange').textContent = mode === 'email' ? 'Voltar' : 'Usar outro email';
  $('#verifySubmit').textContent = mode === 'code' ? 'Confirmar' : 'Enviar código';
  $('#verifyError').textContent = '';
  $('#verifyInfo').textContent = info;
  (mode === 'email' ? $('#verifyEmail') : mode === 'code' ? $('#verifyCode') : $('#verifySubmit')).focus();
}

function sendCode(email) {
  return run($('#verifySubmit'), $('#verifyError'), async () => {
    vf.info = await api('POST', '/api/email/code', email ? { email } : {});
    vf.mode = 'code';
    $('#verifyCode').value = '';
    renderVerify('Código enviado.');
  });
}

function verifySubmit() {
  if (vf.mode === 'email') {
    const email = $('#verifyEmail').value.trim();
    if (!email) { $('#verifyError').textContent = 'Informe seu email.'; return; }
    sendCode(email);
    return;
  }
  if (vf.mode === 'send') { sendCode(); return; }
  run($('#verifySubmit'), $('#verifyError'), async () => {
    const code = $('#verifyCode').value;
    if (code.length !== 6) throw new Error('Digite os 6 números do código.');
    try {
      const r = await api('POST', '/api/email/verify', { code });
      cb.onLoggedIn(r, 'Email confirmado.');
    } catch (e) {
      $('#verifyCode').select();
      throw e;
    }
  });
}

/* =========================================================
 *  Eventos
 * ======================================================= */
export function initAuthFlows(callbacks) {
  cb = { ...cb, ...callbacks };

  $('#authForgot').addEventListener('click', () => showForgot($('#authUser').value.trim()));
  $('#forgotForm').addEventListener('submit', e => {
    e.preventDefault();
    run($('#forgotSubmit'), $('#forgotError'), forgotSubmit);
  });
  $('#forgotResend').addEventListener('click', () => run($('#forgotResend'), $('#forgotError'), async () => {
    await api('POST', '/api/password/forgot', { login: fg.login });
    renderForgot('Se a conta tiver email confirmado, enviamos um código novo. Use o mais recente.');
  }));
  $('#forgotBack').addEventListener('click', () => cb.showLogin());
  digitsOnly($('#forgotCode'));

  $('#verifyForm').addEventListener('submit', e => { e.preventDefault(); verifySubmit(); });
  digitsOnly($('#verifyCode'));
  // Com os 6 números digitados (ou colados), confirma sozinho
  $('#verifyCode').addEventListener('input', () => { if ($('#verifyCode').value.length === 6) verifySubmit(); });
  $('#verifyResend').addEventListener('click', () => sendCode(target()));
  $('#verifyChange').addEventListener('click', () => {
    vf.mode = vf.mode === 'email' ? (vf.info.codePending ? 'code' : 'send') : 'email';
    renderVerify();
  });
  $('#verifyLogout').addEventListener('click', () => cb.logout());
}
