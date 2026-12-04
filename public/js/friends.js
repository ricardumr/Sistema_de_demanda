// Amigos: adicionar pelo usuário, aceitar/recusar pedidos, desfazer amizade.
// Só amigos aparecem em "Compartilhar com" no diálogo de demanda/reunião.
import { S } from './state.js';
import { $, $$, esc, toast, relTime, initials } from './util.js';
import { api } from './api.js';
import { refresh } from './actions.js';
import { avatarHTML } from './views.js';

const dlg = $('#friendsDlg');

// Pessoa que pode não estar em S.users (pedido pendente): avatar só com as iniciais
function personHTML(u, actions, sub = '') {
  const av = S.users.some(x => x.id === u.id) ? avatarHTML(u.id) : `<span class="avatar c0">${esc(initials(u.name))}</span>`;
  return `
    <li class="friend" data-fid="${u.id}">
      ${av}
      <span class="friend-name"><b>${esc(u.name)}</b><span class="muted small">@${esc(u.username)}${sub ? ` · ${esc(sub)}` : ''}</span></span>
      <span class="friend-actions">${actions}</span>
    </li>`;
}

function section(title, list) {
  return list ? `<section class="friends-sec"><h3>${title}</h3><ul class="friend-list">${list}</ul></section>` : '';
}

export function renderFriends() {
  if (!dlg.open) return;
  $('#myUsername').textContent = `@${S.me.username}`;
  const { incoming, outgoing } = S.requests;
  const html = [
    section(`Pedidos para você <span class="count">${incoming.length}</span>`, incoming.map(u => personHTML(u, `
      <button type="button" class="btn-primary sm" data-fr="accept">Aceitar</button>
      <button type="button" class="btn-ghost sm" data-fr="remove">Recusar</button>`, `pediu ${relTime(u.at)}`)).join('')),
    section('Seus amigos', S.friends.map(u => personHTML(u, `
      <button type="button" class="btn-link sm" data-fr="remove" data-confirm="unfriend">Desfazer amizade</button>`)).join('')),
    section('Esperando aceitar', outgoing.map(u => personHTML(u, `
      <button type="button" class="btn-link sm" data-fr="remove">Cancelar pedido</button>`, `pedido ${relTime(u.at)}`)).join('')),
  ].join('');
  $('#friendsBody').innerHTML = html || `
    <div class="empty friends-empty"><b>Nenhum amigo ainda</b>
      Adicione alguém pelo usuário. Quando a pessoa aceitar, vocês podem compartilhar demandas e reuniões: o item aparece para os dois.</div>`;
}

export function openFriends() {
  $('#friendError').textContent = '';
  $('#friendUser').value = '';
  dlg.showModal();
  renderFriends();
  $('#friendUser').focus();
}

async function addFriend(e) {
  e.preventDefault();
  const input = $('#friendUser');
  const username = input.value.trim().replace(/^@/, '');
  const err = $('#friendError');
  err.textContent = '';
  if (!username) { input.focus(); return; }
  const btn = $('#friendAddBtn');
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/friends', { username });
    input.value = '';
    await refresh();
    renderFriends();
    toast(r.status === 'accepted'
      ? `Você e ${r.user.name} agora são amigos`
      : `Pedido enviado para ${r.user.name}. Quando aceitar, vocês podem compartilhar.`);
  } catch (ex) {
    err.textContent = ex.message;
  } finally {
    btn.disabled = false;
    input.focus();
  }
}

async function onAction(e) {
  const b = e.target.closest('[data-fr]');
  if (!b) return;
  const id = Number(b.closest('[data-fid]').dataset.fid);
  const name = b.closest('.friend').querySelector('b').textContent;
  if (b.dataset.confirm === 'unfriend' && !confirm(
    `Desfazer a amizade com ${name}? O que vocês já compartilham continua compartilhado; quem criou cada item pode tirar a outra pessoa.`)) return;
  b.disabled = true;
  try {
    if (b.dataset.fr === 'accept') {
      await api('POST', `/api/friends/${id}/accept`);
      toast(`Você e ${name} agora são amigos`);
    } else {
      await api('DELETE', `/api/friends/${id}`);
    }
    await refresh();
    renderFriends();
  } catch (ex) {
    toast(ex.message);
    b.disabled = false;
  }
}

export function initFriends() {
  $$('[data-dlg-close]', dlg).forEach(b => b.addEventListener('click', () => dlg.close()));
  $('#friendAddForm').addEventListener('submit', addFriend);
  $('#friendsBody').addEventListener('click', onAction);
}
