(() => {
  'use strict';

  /* =========================================================
   *  Constantes e armazenamento
   * ======================================================= */
  const KEY_TASKS = 'demandas.v1';
  const KEY_NOTES = 'demandas.anotacoes.v1';   // lista de anotações com data
  const KEY_NOTES_OLD = 'demandas.notas.v1';   // bloco antigo (texto único) — migrado
  const KEY_VIEW = 'demandas.view';
  const KEY_MIGR_V3 = 'demandas.migr.v3';      // anotações com data → anotações da demanda

  const PRIO = {
    alta:  { label: 'Alta',  w: 0 },
    media: { label: 'Média', w: 1 },
    baixa: { label: 'Baixa', w: 2 },
  };
  const PRIO_CYCLE = { alta: 'media', media: 'baixa', baixa: 'alta' };
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch { toast('Não foi possível salvar no navegador.'); return false; }
    },
  };

  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

  function sanitizeTasks(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter(t => t && typeof t.title === 'string' && t.title.trim())
      .map(t => ({
        id: String(t.id || uid()),
        title: t.title.trim(),
        due: DATE_RE.test(t.due || '') ? t.due : null,
        prio: PRIO[t.prio] ? t.prio : 'media',
        notes: typeof t.notes === 'string' ? t.notes : '',
        done: !!t.done,
        created: Number(t.created) || Date.now(),
        doneAt: t.doneAt ? Number(t.doneAt) : null,
      }));
  }

  function sanitizeNotes(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter(n => n && typeof n.text === 'string' && n.text.trim())
      .map(n => ({
        id: String(n.id || uid()),
        date: DATE_RE.test(n.date || '') ? n.date : null,
        text: n.text,
        created: Number(n.created) || Date.now(),
        updated: Number(n.updated) || Date.now(),
      }));
  }

  let tasks = sanitizeTasks(store.get(KEY_TASKS, []));
  let notes = sanitizeNotes(store.get(KEY_NOTES, []));

  // Migração: o bloco de anotações antigo vira uma anotação "sem data"
  const oldNotes = store.get(KEY_NOTES_OLD, null);
  if (oldNotes !== null) {
    if (typeof oldNotes === 'string' && oldNotes.trim()) {
      notes.push({ id: uid(), date: null, text: oldNotes, created: Date.now(), updated: Date.now() });
    }
    if (store.set(KEY_NOTES, notes)) {
      try { localStorage.removeItem(KEY_NOTES_OLD); } catch { /* sem acesso: tenta de novo na próxima abertura */ }
    }
  }

  // Migração v3: as anotações passaram a pertencer a uma demanda (campo notes da tarefa).
  // Anotação com data cujo dia tem exatamente UMA demanda em aberto vai para ela;
  // as demais ficam como "anotações soltas" para o usuário vincular.
  if (!store.get(KEY_MIGR_V3, false)) {
    let moved = 0;
    notes = notes.filter(n => {
      if (!n.date) return true;
      const sameDay = tasks.filter(t => t.due === n.date && !t.done);
      if (sameDay.length !== 1) return true;
      const t = sameDay[0];
      t.notes = t.notes.trim() ? `${t.notes.trimEnd()}\n\n${n.text}` : n.text;
      moved++;
      return false;
    });
    if (moved) { store.set(KEY_TASKS, tasks); store.set(KEY_NOTES, notes); }
    store.set(KEY_MIGR_V3, true);
  }

  const save = () => store.set(KEY_TASKS, tasks);
  // Anotações vazias (recém-criadas e ainda não escritas) não vão para o armazenamento
  const saveNotes = () => store.set(KEY_NOTES, notes.filter(n => n.text.trim()));

  /* =========================================================
   *  Utilitários
   * ======================================================= */
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[.,;:]+$/, '');
  const firstLine = s => (s.split('\n').find(l => l.trim()) || '').trim();

  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const diffDays = (a, b) => Math.round((fromISO(a) - fromISO(b)) / 86400000);
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

  function fmtDue(s) {
    if (!s) return '';
    const n = diffDays(s, iso(today()));
    if (n === 0) return 'Hoje';
    if (n === 1) return 'Amanhã';
    if (n === -1) return 'Ontem';
    const d = fromISO(s);
    const dm = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}` + (d.getFullYear() !== today().getFullYear() ? `/${d.getFullYear()}` : '');
    const wd = cap(d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''));
    if (n < 0) return `${dm} · ${-n} dias de atraso`;
    if (n < 7) return `${wd}, ${dm}`;
    return dm;
  }

  const fmtShort = s => { const d = fromISO(s); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };

  const ICON_CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
  const ICON_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h10l4 4v12H5z"/><path d="M8 13h8M8 17h5"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';

  /* =========================================================
   *  Entrada rápida com leitura de data/prioridade no texto
   *  Ex.: "Enviar relatório sexta !alta"
   *       "Pagar boleto dia 10"   "Reunião 15/12 !b"
   * ======================================================= */
  const WEEKDAYS = new Map([
    ['domingo', 0], ['segunda', 1], ['terca', 2], ['quarta', 3], ['quinta', 4], ['sexta', 5], ['sabado', 6],
    ['dom', 0], ['seg', 1], ['ter', 2], ['qua', 3], ['qui', 4], ['sex', 5], ['sab', 6],
  ]);
  const PRIO_TOKENS = new Map([
    ['alta', 'alta'], ['a', 'alta'], ['1', 'alta'], ['urgente', 'alta'],
    ['media', 'media'], ['m', 'media'], ['2', 'media'],
    ['baixa', 'baixa'], ['b', 'baixa'], ['3', 'baixa'],
  ]);
  const CONNECTORS = new Set(['ate', 'para', 'pra', 'dia', 'na', 'no', 'em']);

  function prioToken(word) {
    const m = norm(word).match(/^!(\w+)$/);
    return m ? PRIO_TOKENS.get(m[1]) || null : null;
  }

  // Lê só as palavras do FINAL do texto, para não confundir "segunda via do boleto".
  function dateFromWords(words, end) {
    const t0 = today();
    const w = norm(words[end - 1]);
    const prev = end >= 2 ? norm(words[end - 2]) : '';

    if (w === 'hoje') return { d: t0, n: 1 };
    if (w === 'amanha') {
      if (end >= 3 && prev === 'de' && norm(words[end - 3]) === 'depois') return { d: addDays(t0, 2), n: 3 };
      return { d: addDays(t0, 1), n: 1 };
    }
    const wdKey = w.replace(/-feira$/, '');
    if (WEEKDAYS.has(wdKey)) {
      const delta = (WEEKDAYS.get(wdKey) - t0.getDay() + 7) % 7;
      return { d: addDays(t0, delta), n: 1 };
    }
    let m = w.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
    if (m) {
      const day = +m[1], mon = +m[2];
      const yr = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : t0.getFullYear();
      const dt = new Date(yr, mon - 1, day);
      if (dt.getMonth() !== mon - 1 || dt.getDate() !== day) return null;
      if (!m[3] && diffDays(iso(dt), iso(t0)) < -60) dt.setFullYear(yr + 1);
      return { d: dt, n: 1 };
    }
    m = w.match(/^(\d{1,2})$/);
    if (m && prev === 'dia') {
      const day = +m[1];
      if (day < 1 || day > 31) return null;
      let dt = new Date(t0.getFullYear(), t0.getMonth(), day);
      if (dt.getDate() !== day || dt < t0) {
        dt = new Date(t0.getFullYear(), t0.getMonth() + 1, day);
        if (dt.getDate() !== day) return null;
      }
      return { d: dt, n: 1 };
    }
    return null;
  }

  function parseQuick(raw) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    let due = null, prio = null, end = words.length;

    let progressed = true;
    while (end > 0 && progressed) {
      progressed = false;
      if (!prio) {
        const p = prioToken(words[end - 1]);
        if (p) { prio = p; end--; progressed = true; continue; }
      }
      if (!due) {
        const r = dateFromWords(words, end);
        if (r) {
          due = iso(r.d);
          end -= r.n;
          while (end > 1 && CONNECTORS.has(norm(words[end - 1]))) end--;
          progressed = true;
        }
      }
    }

    const kept = words.slice(0, end);
    if (!prio) {
      const i = kept.findIndex(prioToken);
      if (i >= 0) { prio = prioToken(kept[i]); kept.splice(i, 1); }
    }
    const title = kept.join(' ').trim() || raw.trim();
    return { title, due, prio };
  }

  /* =========================================================
   *  Estado de interface
   * ======================================================= */
  const ui = {
    view: store.get(KEY_VIEW, 'lista'),
    filter: 'todas',
    search: '',
    noteSearch: '',
    notesOnlyWith: false,
    showDone: false,
    showDoneNotes: false,
    qPrio: 'media',
    calMonth: (() => { const t = today(); return new Date(t.getFullYear(), t.getMonth(), 1); })(),
    selDay: iso(today()),
  };
  if (!['lista', 'agenda', 'notas'].includes(ui.view)) ui.view = 'lista';

  let justCreatedNoteId = null;

  const qText = $('#qText'), qDate = $('#qDate'), qPreview = $('#qPreview');

  function setPick(container, value) {
    $$('button', container).forEach(b => {
      const on = b.dataset.p === value;
      b.classList.toggle('sel', on);
      b.setAttribute('aria-checked', on);
    });
  }

  /* =========================================================
   *  Ações sobre tarefas
   * ======================================================= */
  function addTask({ title, due, prio }) {
    tasks.push({ id: uid(), title, due, prio, notes: '', done: false, created: Date.now(), doneAt: null });
    save();
    render();
  }

  function updateTask(id, patch) {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    Object.assign(t, patch);
    save();
    render();
  }

  function toggleTask(id) {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    updateTask(id, { done: !t.done, doneAt: t.done ? null : Date.now() });
    if (t.done) toast('Tarefa concluída ✓', () => updateTask(id, { done: false, doneAt: null }));
  }

  function deleteTask(id) {
    const idx = tasks.findIndex(x => x.id === id);
    if (idx < 0) return;
    const [removed] = tasks.splice(idx, 1);
    save();
    render();
    toast('Tarefa excluída', () => { tasks.splice(idx, 0, removed); save(); render(); });
  }

  function clearDone() {
    const before = tasks;
    const n = tasks.filter(t => t.done).length;
    if (!n) return;
    tasks = tasks.filter(t => !t.done);
    save();
    render();
    toast(`${n} concluída(s) removida(s)`, () => { tasks = before; save(); render(); });
  }

  /* =========================================================
   *  Ações sobre anotações
   * ======================================================= */
  const noteById = id => notes.find(n => n.id === id);

  // Anotação solta (ainda sem demanda)
  function createLooseNote() {
    const n = { id: uid(), date: null, text: '', created: Date.now(), updated: Date.now() };
    notes.unshift(n);
    justCreatedNoteId = n.id;
    render();
    const el = $(`#looseList [data-note="${n.id}"] .note-text`);
    if (el) { el.focus(); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }

  // Move o texto de uma anotação solta para as anotações de uma demanda
  function linkNote(noteId, taskId) {
    const idx = notes.findIndex(n => n.id === noteId);
    const t = tasks.find(x => x.id === taskId);
    if (idx < 0 || !t) return;
    const n = notes[idx];
    if (!n.text.trim()) { toast('Escreva a anotação antes de vincular.'); render(); return; }
    const prev = t.notes;
    t.notes = t.notes.trim() ? `${t.notes.trimEnd()}\n\n${n.text}` : n.text;
    notes.splice(idx, 1);
    save();
    saveNotes();
    render();
    toast(`Vinculada a “${t.title}”`, () => { t.notes = prev; notes.splice(idx, 0, n); save(); saveNotes(); render(); });
  }

  function deleteNote(id) {
    const idx = notes.findIndex(n => n.id === id);
    if (idx < 0) return;
    const [removed] = notes.splice(idx, 1);
    saveNotes();
    render();
    if (removed.text.trim()) toast('Anotação excluída', () => { notes.splice(idx, 0, removed); saveNotes(); render(); });
  }

  // Remove da memória anotações que ficaram vazias (exceto a que está sendo escrita)
  function pruneEmptyNotes(keepId) {
    notes = notes.filter(n => n.text.trim() || n.id === keepId || n.id === justCreatedNoteId);
  }

  /* =========================================================
   *  Renderização
   * ======================================================= */
  const byDueThenPrio = (a, b) =>
    (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') ||
    PRIO[a.prio].w - PRIO[b.prio].w ||
    a.created - b.created;
  const byPrio = (a, b) => PRIO[a.prio].w - PRIO[b.prio].w || a.created - b.created;

  function taskHTML(t) {
    const overdue = !t.done && t.due && t.due < iso(today());
    const fl = firstLine(t.notes);
    return `
      <li class="task prio-${t.prio}${t.done ? ' done' : ''}${overdue ? ' overdue' : ''}" data-id="${esc(t.id)}">
        <button class="check" data-act="toggle" aria-pressed="${t.done}" aria-label="${t.done ? 'Reabrir' : 'Concluir'}: ${esc(t.title)}"></button>
        <div class="t-body" data-act="edit">
          <div class="t-title">${esc(t.title)}</div>
          <div class="t-meta">
            <button class="badge prio-${t.prio}" data-act="cycle" title="Clique para trocar a prioridade">${PRIO[t.prio].label}</button>
            ${t.due ? `<span class="due">${ICON_CAL}${esc(fmtDue(t.due))}</span>` : ''}
            ${t.notes.trim() ? `<span class="has-notes" title="Tem anotações">${ICON_NOTE}</span>` : ''}
          </div>
          ${fl ? `<div class="t-notes">${esc(fl)}</div>` : ''}
        </div>
      </li>`;
  }

  // Demanda com o seu bloco de anotações aberto logo abaixo (Agenda e aba Anotações)
  function taskWithNotesHTML(t) {
    const overdue = !t.done && t.due && t.due < iso(today());
    return `
      <li class="task with-notes prio-${t.prio}${t.done ? ' done' : ''}${overdue ? ' overdue' : ''}" data-id="${esc(t.id)}">
        <button class="check" data-act="toggle" aria-pressed="${t.done}" aria-label="${t.done ? 'Reabrir' : 'Concluir'}: ${esc(t.title)}"></button>
        <div class="t-body" data-act="edit">
          <div class="t-title">${esc(t.title)}</div>
          <div class="t-meta">
            <button class="badge prio-${t.prio}" data-act="cycle" title="Clique para trocar a prioridade">${PRIO[t.prio].label}</button>
            ${t.due ? `<span class="due">${ICON_CAL}${esc(fmtDue(t.due))}</span>` : '<span class="due">Sem data</span>'}
          </div>
        </div>
        <textarea class="task-notes" rows="2" aria-label="Anotações de ${esc(t.title)}"
          placeholder="Anotações desta demanda: o que falar, o que levar, contatos, valores…">${esc(t.notes)}</textarea>
      </li>`;
  }

  // Anotação solta: ainda não pertence a nenhuma demanda
  function looseNoteHTML(n) {
    const open = tasks.filter(t => !t.done).sort(byDueThenPrio);
    return `
      <article class="note" data-note="${esc(n.id)}">
        <div class="note-head">
          ${n.date ? `<span class="note-when">${ICON_CAL}de ${esc(fmtShort(n.date))}</span>` : ''}
          <select class="note-link" data-nact="link" aria-label="Vincular a uma demanda">
            <option value="">Vincular a uma demanda…</option>
            ${open.map(t => `<option value="${esc(t.id)}">${esc(t.title)}${t.due ? ' — ' + esc(fmtShort(t.due)) : ''}</option>`).join('')}
          </select>
          <span class="spacer"></span>
          <button type="button" class="icon-btn sm danger" data-nact="del" aria-label="Excluir anotação" title="Excluir anotação">${ICON_TRASH}</button>
        </div>
        <textarea class="note-text" rows="2" aria-label="Texto da anotação"
          placeholder="Ideia, recado, lembrete…">${esc(n.text)}</textarea>
      </article>`;
  }

  const GROUPS = [
    ['atrasadas', 'Atrasadas'], ['hoje', 'Hoje'], ['amanha', 'Amanhã'],
    ['semana', 'Próximos 7 dias'], ['depois', 'Mais adiante'], ['semdata', 'Sem data'],
  ];

  function groupOf(t, todayS) {
    if (!t.due) return 'semdata';
    const n = diffDays(t.due, todayS);
    if (n < 0) return 'atrasadas';
    if (n === 0) return 'hoje';
    if (n === 1) return 'amanha';
    if (n <= 7) return 'semana';
    return 'depois';
  }

  function renderSummary() {
    const todayS = iso(today());
    const open = tasks.filter(t => !t.done);
    const late = open.filter(t => t.due && t.due < todayS).length;
    const forToday = open.filter(t => t.due === todayS).length;
    const high = open.filter(t => t.prio === 'alta').length;
    $('#summary').innerHTML = open.length
      ? `<b>${open.length}</b> em aberto · ${late ? `<b class="late">${late}</b> atrasada(s) · ` : ''}<b>${forToday}</b> para hoje · <b>${high}</b> de prioridade alta`
      : '';
  }

  function renderList() {
    const todayS = iso(today());
    const q = norm(ui.search.trim());
    const visible = tasks.filter(t =>
      (ui.filter === 'todas' || t.prio === ui.filter) &&
      (!q || norm(t.title + ' ' + t.notes).includes(q)));

    const open = visible.filter(t => !t.done);
    const done = visible.filter(t => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

    let html = '';
    for (const [key, label] of GROUPS) {
      const items = open.filter(t => groupOf(t, todayS) === key)
        .sort(key === 'hoje' || key === 'amanha' || key === 'semdata' ? byPrio : byDueThenPrio);
      if (!items.length) continue;
      html += `
        <section class="group${key === 'atrasadas' ? ' late' : ''}">
          <div class="group-head"><h3>${label}</h3><span class="count">${items.length}</span></div>
          <ul class="tasks">${items.map(taskHTML).join('')}</ul>
        </section>`;
    }

    if (done.length) {
      html += `
        <section class="group">
          <div class="group-head">
            <h3>Concluídas</h3><span class="count">${done.length}</span><span class="spacer"></span>
            <button class="btn-link" data-act="toggle-done">${ui.showDone ? 'Ocultar' : 'Mostrar'}</button>
            <button class="btn-link" data-act="clear-done">Limpar</button>
          </div>
          ${ui.showDone ? `<ul class="tasks">${done.map(taskHTML).join('')}</ul>` : ''}
        </section>`;
    }

    if (!html) {
      html = tasks.length
        ? `<div class="empty"><b>Nada encontrado</b>Ajuste a busca ou o filtro de prioridade.</div>`
        : `<div class="empty"><b>Nenhuma tarefa ainda</b>Digite no campo acima e aperte <kbd>Enter</kbd>.</div>`;
    }
    $('#lista').innerHTML = html;
  }

  function renderCalendar() {
    const m = ui.calMonth;
    const todayS = iso(today());
    $('#calTitle').textContent = cap(m.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }));

    const daysInMonth = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    const weeks = Math.ceil((m.getDay() + daysInMonth) / 7);
    const start = addDays(m, -m.getDay());

    const tasksByDay = new Map();
    for (const t of tasks) {
      if (!t.due) continue;
      if (!tasksByDay.has(t.due)) tasksByDay.set(t.due, []);
      tasksByDay.get(t.due).push(t);
    }
    let html = '';
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i);
      const ds = iso(d);
      const dayTasks = (tasksByDay.get(ds) || []).sort((a, b) => a.done - b.done || byPrio(a, b));
      const cls = ['cal-cell'];
      if (d.getMonth() !== m.getMonth()) cls.push('other');
      if (ds === todayS) cls.push('today');
      if (ds === ui.selDay) cls.push('sel');

      const items = dayTasks.map(t => {
        const hasNotes = !!t.notes.trim();
        return `<div class="pill prio-${t.prio}${t.done ? ' done' : ''}" draggable="true" data-act="edit" data-id="${esc(t.id)}"
          title="${esc(t.title)}${hasNotes ? ' (tem anotações)' : ''}">${hasNotes ? ICON_NOTE : ''}${esc(t.title)}</div>`;
      });
      const dots = dayTasks.slice(0, 4).map(t => `<span class="dot prio-${t.prio}${t.done ? ' done' : ''}"></span>`);

      let label = cap(d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));
      if (dayTasks.length) label += `, ${dayTasks.length} demanda(s)`;

      html += `
        <div class="${cls.join(' ')}" data-act="day" data-date="${ds}" role="button" tabindex="0" aria-label="${esc(label)}">
          <span class="num">${d.getDate()}</span>
          ${items.slice(0, 3).join('')}
          ${items.length > 3 ? `<span class="more">+${items.length - 3} mais</span>` : ''}
          ${dots.length ? `<div class="dots">${dots.join('')}</div>` : ''}
        </div>`;
    }
    $('#calGrid').innerHTML = html;
  }

  function renderDayPanel() {
    const d = fromISO(ui.selDay);
    const dayTasks = tasks.filter(t => t.due === ui.selDay).sort((a, b) => a.done - b.done || byPrio(a, b));
    const dayLoose = notes.filter(n => n.date === ui.selDay);
    const title = cap(d.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }));

    $('#dayPanel').innerHTML = `
      <h3>${esc(title)}</h3>
      <div class="panel-sec">
        <h4>Demandas do dia e suas anotações</h4>
        ${dayTasks.length
          ? `<ul class="tasks">${dayTasks.map(taskWithNotesHTML).join('')}</ul>`
          : `<p class="hint">Nenhuma demanda neste dia. Digite no campo do topo — ela já entra com esta data.</p>`}
      </div>
      ${dayLoose.length ? `
        <div class="panel-sec">
          <h4>Anotações soltas deste dia</h4>
          <div class="notes-list">${dayLoose.map(looseNoteHTML).join('')}</div>
        </div>` : ''}`;
  }

  function renderNotes() {
    const todayS = iso(today());
    const q = norm(ui.noteSearch.trim());
    const match = t => !q || norm(t.title + ' ' + t.notes).includes(q);
    const open = tasks.filter(t => !t.done && match(t) && (!ui.notesOnlyWith || t.notes.trim()));

    let html = '';
    for (const [key, label] of GROUPS) {
      const items = open.filter(t => groupOf(t, todayS) === key).sort(byDueThenPrio);
      if (!items.length) continue;
      html += `
        <section class="group${key === 'atrasadas' ? ' late' : ''}">
          <div class="group-head"><h3>${label}</h3><span class="count">${items.length}</span></div>
          <ul class="tasks">${items.map(taskWithNotesHTML).join('')}</ul>
        </section>`;
    }

    const doneWithNotes = tasks.filter(t => t.done && t.notes.trim() && match(t))
      .sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    if (doneWithNotes.length) {
      html += `
        <section class="group">
          <div class="group-head">
            <h3>Concluídas com anotações</h3><span class="count">${doneWithNotes.length}</span><span class="spacer"></span>
            <button class="btn-link" data-act="toggle-done-notes">${ui.showDoneNotes ? 'Ocultar' : 'Mostrar'}</button>
          </div>
          ${ui.showDoneNotes ? `<ul class="tasks">${doneWithNotes.map(taskWithNotesHTML).join('')}</ul>` : ''}
        </section>`;
    }

    if (!html) {
      html = !tasks.length
        ? `<div class="empty"><b>Nenhuma demanda ainda</b>Cadastre no campo acima — cada demanda ganha o seu bloco de anotações.</div>`
        : q ? `<div class="empty"><b>Nada encontrado</b>Tente outra palavra na busca.</div>`
        : `<div class="empty"><b>Nenhuma demanda com anotações</b>Escolha “Todas” para escrever na demanda que quiser.</div>`;
    }
    $('#notesList').innerHTML = html;

    const loose = notes
      .filter(n => !q || norm(n.text).includes(q) || n.id === justCreatedNoteId)
      .sort((a, b) => b.updated - a.updated);
    $('#looseList').innerHTML = loose.length
      ? `<div class="notes-list">${loose.map(looseNoteHTML).join('')}</div>`
      : `<p class="hint">Para ideias e lembretes que ainda não são de nenhuma demanda. Depois é só vincular.</p>`;
  }

  function renderView() {
    $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.view === ui.view));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${ui.view}`));
  }

  function autosize(el) {
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }
  const autosizeAll = () => $$('.view.active .note-text, .view.active .task-notes').forEach(autosize);

  // Se o usuário estiver escrevendo numa anotação, guarda onde estava o cursor
  function captureFocus() {
    const a = document.activeElement;
    if (!a || !a.matches || !a.matches('.note-text, .task-notes')) return null;
    const where = ['#dayPanel', '#notesList', '#looseList'].find(sel => $(sel).contains(a));
    if (!where) return null;
    const isNote = a.matches('.note-text');
    const id = isNote ? a.closest('[data-note]').dataset.note : a.closest('[data-id]').dataset.id;
    return {
      noteId: isNote ? id : null,
      selector: isNote ? `${where} [data-note="${id}"] .note-text` : `${where} [data-id="${id}"] .task-notes`,
      s: a.selectionStart, e: a.selectionEnd,
    };
  }

  function render() {
    const focus = captureFocus();

    pruneEmptyNotes(focus && focus.noteId);
    renderView();
    renderSummary();
    renderList();
    renderCalendar();
    renderDayPanel();
    renderNotes();
    autosizeAll();

    if (focus) {
      const el = $(focus.selector);
      if (el) { el.focus(); el.setSelectionRange(focus.s, focus.e); }
    }
  }

  /* =========================================================
   *  Entrada rápida — eventos
   * ======================================================= */
  function updatePreview() {
    const raw = qText.value.trim();
    if (!raw) { qPreview.innerHTML = ''; return; }
    const p = parseQuick(raw);
    const parts = [];
    if (p.due) parts.push(`<span class="tag">📅 ${esc(fmtDue(p.due))}</span>`);
    if (p.prio) parts.push(`<span class="tag">Prioridade ${PRIO[p.prio].label}</span>`);
    qPreview.innerHTML = parts.length ? `Detectado: ${parts.join('')}` : '';
  }

  qText.addEventListener('input', updatePreview);

  $('#qPrio').addEventListener('click', e => {
    const b = e.target.closest('button[data-p]');
    if (!b) return;
    ui.qPrio = b.dataset.p;
    setPick($('#qPrio'), ui.qPrio);
  });

  $('#quickForm').addEventListener('submit', e => {
    e.preventDefault();
    const raw = qText.value.trim();
    if (!raw) return;
    const p = parseQuick(raw);
    const due = p.due || qDate.value || null;
    if (due && ui.view === 'agenda') {
      ui.selDay = due;
      const d = fromISO(due);
      ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    }
    addTask({ title: p.title, due, prio: p.prio || ui.qPrio });

    toast(`Adicionada${due ? ' · ' + fmtDue(due) : ''}`);
    qText.value = '';
    qPreview.innerHTML = '';
    ui.qPrio = 'media';
    setPick($('#qPrio'), ui.qPrio);
    qDate.value = ui.view === 'agenda' ? ui.selDay : '';
    qText.focus();
  });

  /* =========================================================
   *  Cliques gerais (delegação)
   * ======================================================= */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act], [data-nact]');
    if (!el) return;

    if (el.dataset.nact) {
      const noteId = el.closest('[data-note]')?.dataset.note;
      switch (el.dataset.nact) {
        case 'del': deleteNote(noteId); break;
        case 'new-loose': createLooseNote(); break;
      }
      return;
    }

    const id = el.closest('[data-id]')?.dataset.id;
    switch (el.dataset.act) {
      case 'toggle': toggleTask(id); break;
      case 'cycle': {
        const t = tasks.find(x => x.id === id);
        if (t) updateTask(id, { prio: PRIO_CYCLE[t.prio] });
        break;
      }
      case 'edit': openEdit(id); break;
      case 'toggle-done': ui.showDone = !ui.showDone; renderList(); break;
      case 'toggle-done-notes': ui.showDoneNotes = !ui.showDoneNotes; renderNotes(); autosizeAll(); break;
      case 'clear-done': clearDone(); break;
      case 'day': selectDay(el.dataset.date); break;
    }
  });

  function switchView(view) {
    ui.view = view;
    store.set(KEY_VIEW, view);
    if (view === 'agenda' && !qDate.value) qDate.value = ui.selDay;
    if (view === 'lista' && qDate.value === ui.selDay) qDate.value = '';
    render();
  }

  $$('.tab').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

  $('#search').addEventListener('input', e => { ui.search = e.target.value; renderList(); });

  $('#prioFilter').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    ui.filter = b.dataset.f;
    $$('#prioFilter button').forEach(x => x.classList.toggle('sel', x === b));
    renderList();
  });

  /* =========================================================
   *  Anotações — eventos (servem para a aba Anotações e para a Agenda)
   * ======================================================= */
  let noteSaveTimer, taskSaveTimer;

  // Escrever não redesenha a tela (o cursor não pula); só salva com um pequeno atraso
  document.addEventListener('input', e => {
    if (e.target.matches('.task-notes')) {
      const t = tasks.find(x => x.id === e.target.closest('[data-id]').dataset.id);
      if (!t) return;
      const wasEmpty = !t.notes.trim();
      t.notes = e.target.value;
      autosize(e.target);
      if (wasEmpty !== !t.notes.trim()) renderCalendar();   // ícone de anotação na agenda
      clearTimeout(taskSaveTimer);
      taskSaveTimer = setTimeout(save, 300);
      return;
    }
    if (e.target.matches('.note-text')) {
      const n = noteById(e.target.closest('[data-note]').dataset.note);
      if (!n) return;
      n.text = e.target.value;
      n.updated = Date.now();
      autosize(e.target);
      clearTimeout(noteSaveTimer);
      noteSaveTimer = setTimeout(saveNotes, 300);
    }
  });

  document.addEventListener('change', e => {
    if (!e.target.matches('[data-nact="link"]') || !e.target.value) return;
    linkNote(e.target.closest('[data-note]').dataset.note, e.target.value);
  });

  document.addEventListener('focusout', e => {
    if (e.target.matches && e.target.matches('.note-text') && e.target.closest('[data-note]')?.dataset.note === justCreatedNoteId) {
      justCreatedNoteId = null;
    }
  });

  $('#nSearch').addEventListener('input', e => { ui.noteSearch = e.target.value; renderNotes(); autosizeAll(); });

  $('#notesFilter').addEventListener('click', e => {
    const b = e.target.closest('button[data-nf]');
    if (!b) return;
    ui.notesOnlyWith = b.dataset.nf === 'com';
    $$('#notesFilter button').forEach(x => x.classList.toggle('sel', x === b));
    renderNotes();
    autosizeAll();
  });

  // Garante que nada digitado se perca ao fechar a página
  const flush = () => { save(); saveNotes(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  /* =========================================================
   *  Agenda
   * ======================================================= */
  function selectDay(ds) {
    ui.selDay = ds;
    qDate.value = ds;
    const d = fromISO(ds);
    ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    render();
  }

  $('#calPrev').addEventListener('click', () => { ui.calMonth = new Date(ui.calMonth.getFullYear(), ui.calMonth.getMonth() - 1, 1); renderCalendar(); });
  $('#calNext').addEventListener('click', () => { ui.calMonth = new Date(ui.calMonth.getFullYear(), ui.calMonth.getMonth() + 1, 1); renderCalendar(); });
  $('#calToday').addEventListener('click', () => selectDay(iso(today())));

  const grid = $('#calGrid');
  grid.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.cal-cell')) { e.preventDefault(); selectDay(e.target.dataset.date); }
  });
  // Arrastar tarefa para outro dia (desktop)
  grid.addEventListener('dragstart', e => {
    const p = e.target.closest('.pill[data-id]');
    if (!p) return;
    e.dataTransfer.setData('text/plain', p.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  grid.addEventListener('dragover', e => {
    const c = e.target.closest('.cal-cell');
    if (!c) return;
    e.preventDefault();
    $$('.cal-cell.drop', grid).forEach(x => x !== c && x.classList.remove('drop'));
    c.classList.add('drop');
  });
  grid.addEventListener('dragleave', e => {
    const c = e.target.closest('.cal-cell');
    if (c && !c.contains(e.relatedTarget)) c.classList.remove('drop');
  });
  grid.addEventListener('drop', e => {
    const c = e.target.closest('.cal-cell');
    if (!c) return;
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    const t = tasks.find(x => x.id === id);
    if (!t || t.due === c.dataset.date) { renderCalendar(); return; }
    const old = t.due;
    updateTask(id, { due: c.dataset.date });
    toast(`Movida para ${fmtDue(c.dataset.date)}`, () => updateTask(id, { due: old }));
  });

  /* =========================================================
   *  Diálogo de edição de tarefa
   * ======================================================= */
  const dlg = $('#editDlg');
  let editingId = null;

  function openEdit(id) {
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    editingId = id;
    $('#eTitle').value = t.title;
    $('#eDate').value = t.due || '';
    $('#eNotes').value = t.notes;
    $('#ePrio').dataset.value = t.prio;
    setPick($('#ePrio'), t.prio);
    dlg.showModal();
  }

  $('#ePrio').addEventListener('click', e => {
    const b = e.target.closest('button[data-p]');
    if (!b) return;
    $('#ePrio').dataset.value = b.dataset.p;
    setPick($('#ePrio'), b.dataset.p);
  });

  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'save' && editingId) {
      const title = $('#eTitle').value.trim();
      if (title) {
        updateTask(editingId, {
          title,
          due: $('#eDate').value || null,
          prio: $('#ePrio').dataset.value || 'media',
          notes: $('#eNotes').value,
        });
      }
    }
    editingId = null;
    dlg.returnValue = '';
  });

  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close('cancel'); });

  $('#eDelete').addEventListener('click', () => {
    const id = editingId;
    dlg.close('cancel');
    deleteTask(id);
  });

  /* =========================================================
   *  Backup: exportar / importar
   * ======================================================= */
  $('#btnExport').addEventListener('click', () => {
    saveNotes();
    const data = {
      app: 'demandas', version: 2, exportedAt: new Date().toISOString(),
      tasks, notes: notes.filter(n => n.text.trim()),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `demandas-backup-${iso(today())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('#fileImport').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const inTasks = sanitizeTasks(Array.isArray(data) ? data : data.tasks);
      const taskMap = new Map(tasks.map(t => [t.id, t]));
      inTasks.forEach(t => taskMap.set(t.id, t));
      tasks = [...taskMap.values()];
      save();

      let inNotes = [];
      if (Array.isArray(data.notes)) inNotes = sanitizeNotes(data.notes);
      else if (typeof data.notes === 'string' && data.notes.trim()) {   // backup da versão antiga
        inNotes = [{ id: uid(), date: null, text: data.notes, created: Date.now(), updated: Date.now() }];
      }
      const noteMap = new Map(notes.map(n => [n.id, n]));
      inNotes.forEach(n => noteMap.set(n.id, n));
      notes = [...noteMap.values()];
      saveNotes();

      render();
      toast(`Importado: ${inTasks.length} tarefa(s), ${inNotes.length} anotação(ões)`);
    } catch {
      toast('Arquivo inválido. Use um backup exportado por este site.');
    }
  });

  /* =========================================================
   *  Toast
   * ======================================================= */
  let toastTimer;
  function toast(msg, undo) {
    const el = $('#toast');
    el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Desfazer</button>' : ''}`;
    if (undo) el.querySelector('button').onclick = () => { undo(); el.classList.remove('show'); };
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), undo ? 6000 : 2500);
  }

  /* =========================================================
   *  Atalhos e sincronização entre abas
   * ======================================================= */
  document.addEventListener('keydown', e => {
    if (dlg.open) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (!typing && (e.key === 'n' || e.key === '/')) {
      e.preventDefault();
      qText.focus();
    }
  });

  window.addEventListener('storage', e => {
    const writing = document.activeElement && document.activeElement.matches('.note-text, .task-notes');
    if (writing) return;   // não atrapalha quem está digitando; atualiza na próxima ação
    if (e.key === KEY_TASKS) { tasks = sanitizeTasks(store.get(KEY_TASKS, [])); render(); }
    if (e.key === KEY_NOTES) {
      notes = sanitizeNotes(store.get(KEY_NOTES, []));
      render();
    }
  });

  // Atualiza "Hoje/Amanhã/atrasadas" quando o dia vira com a página aberta
  let lastDay = iso(today());
  setInterval(() => {
    const d = iso(today());
    if (d !== lastDay) { lastDay = d; render(); }
  }, 60000);

  /* =========================================================
   *  Início
   * ======================================================= */
  setPick($('#qPrio'), ui.qPrio);
  if (ui.view === 'agenda') qDate.value = ui.selDay;
  render();
  if (window.matchMedia('(min-width: 721px)').matches) qText.focus();
})();
