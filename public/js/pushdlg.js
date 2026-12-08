// Janela "Notificações": ativa ou desativa as notificações push neste aparelho e manda um teste.
import { $, $$, esc, toast } from './util.js';
import { api } from './api.js';
import { pushSupported, secure, isIOS, isStandalone, currentSubscription, enablePush, disablePush } from './push.js';

const dlg = $('#pushDlg');
let busy = false;

export function openPushDialog() {
  $('#pushError').textContent = '';
  dlg.showModal();
  render();
}

const INFO = '<p class="muted small">Os lembretes chegam na barra de notificações mesmo com o sistema fechado. Ative em cada aparelho (celular ou computador) em que quiser receber.</p>';

async function render() {
  const body = $('#pushBody');
  if (!pushSupported()) {
    let msg;
    if (isIOS() && !isStandalone()) {
      msg = 'No iPhone, as notificações só funcionam com o sistema na Tela de Início: no Safari, toque em <b>Compartilhar</b> › <b>Adicionar à Tela de Início</b>, abra o Demandas pelo ícone criado e ative aqui. Precisa do iOS 16.4 ou mais novo.';
    } else if (!secure()) {
      msg = 'As notificações precisam de conexão segura (https). Abra o sistema pelo endereço da Vercel, ou por <b>localhost</b> no computador do servidor.';
    } else {
      msg = 'Este navegador não aceita notificações push. No Android, use o Chrome; no computador, Chrome, Edge ou Firefox.';
    }
    body.innerHTML = `<p>${msg}</p>`;
    return;
  }
  body.innerHTML = '<p class="muted">Carregando…</p>';
  let info = null, sub = null;
  try { [info, sub] = await Promise.all([api('GET', '/api/push'), currentSubscription()]); } catch (e) {
    body.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
    return;
  }
  const blocked = Notification.permission === 'denied';
  const on = !!sub && Notification.permission === 'granted';
  const others = info.devices - (on ? 1 : 0);
  // Na Vercel quem confere os lembretes é um agendador; sem ele (ou parado há mais de 10 min), nada chega
  const stalled = info.scheduler === 'externo' && (!info.lastTick || Date.now() - info.lastTick > 10 * 60e3);

  body.innerHTML = `
    <div class="push-state ${on ? 'on' : ''}">
      <b>${on ? 'Ativadas neste aparelho' : blocked ? 'Bloqueadas neste navegador' : 'Desativadas neste aparelho'}</b>
      ${on ? '<span class="acc-ok">ligado</span>' : ''}
    </div>
    ${blocked && !on ? '<p class="small">O navegador está bloqueando as notificações deste site. Libere nas configurações do site (no cadeado ao lado do endereço, ou em Configurações › Notificações no celular) e volte aqui.</p>' : ''}
    ${INFO}
    ${others > 0 ? `<p class="muted small">Também ativadas em mais ${others} aparelho${others > 1 ? 's' : ''} seu${others > 1 ? 's' : ''}.</p>` : ''}
    ${stalled ? '<p class="push-warn small">O servidor ainda não está conferindo os lembretes sozinho, então as notificações não vão chegar. Quem cuida do sistema precisa ligar o agendador (veja “Notificações push” no README).</p>' : ''}
    <div class="push-actions">
      ${on
    ? '<button type="button" class="btn-ghost" data-push="test">Enviar notificação de teste</button><button type="button" class="btn-ghost" data-push="off">Desativar neste aparelho</button>'
    : `<button type="button" class="btn-primary" data-push="on"${blocked ? ' disabled' : ''}>Ativar neste aparelho</button>`}
    </div>`;
}

async function act(kind, btn) {
  if (busy) return;
  busy = true;
  const err = $('#pushError');
  err.textContent = '';
  for (const b of $$('[data-push]', dlg)) b.disabled = true;
  try {
    if (kind === 'on') {
      await enablePush();
      toast('Notificações ativadas neste aparelho');
      const sub = await currentSubscription();
      await api('POST', '/api/push/test', { endpoint: sub?.endpoint }).catch(() => {});
    } else if (kind === 'off') {
      await disablePush();
      toast('Notificações desativadas neste aparelho');
    } else if (kind === 'test') {
      const sub = await currentSubscription();
      await api('POST', '/api/push/test', { endpoint: sub?.endpoint });
      toast('Notificação de teste enviada');
    }
  } catch (e) {
    err.textContent = e.message;
  } finally {
    busy = false;
    if (btn.isConnected) btn.disabled = false;
    if (dlg.open) await render();
  }
}

export function initPushDialog() {
  $$('[data-dlg-close]', dlg).forEach(b => b.addEventListener('click', () => dlg.close()));
  dlg.addEventListener('click', e => {
    const b = e.target.closest('[data-push]');
    if (b) act(b.dataset.push, b);
  });
}
