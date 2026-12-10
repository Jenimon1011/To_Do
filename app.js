'use strict';

/* ================= Date helpers ================= */
const pad = n => String(n).padStart(2, '0');
const keyOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(new Date());
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const longDate = k => fromKey(k).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const shortDate = k => fromKey(k).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/* ================= Storage ================= */
const STORE_KEY = 'daybook.v1';

const DEFAULT_TASKS = [
  ['Learn German', 'Vocabulary, grammar or a little listening', 0],
  ['Work on my thesis', '', 0],
  ['Improve my skills', '', 0],
  ['Do nothing for 5 minutes', 'Sit, breathe, let the mind wander', 5],
  ['Read something', '', 0],
];

function seed() {
  const t = todayKey();
  return {
    version: 1,
    tasks: DEFAULT_TASKS.map(([title, note, timer]) => ({
      id: uid(), title, note, repeat: true, timer, createdAt: t, completedOn: null,
    })),
    log: {},   // { 'YYYY-MM-DD': [habitId, ...] }
    notes: {}, // { 'YYYY-MM-DD': 'text' }
    theme: 'auto',
  };
}

function isValidState(s) {
  return s && typeof s === 'object' && Array.isArray(s.tasks) &&
    s.tasks.every(t => t && typeof t.id === 'string' && typeof t.title === 'string');
}

let storageOk = true;
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (isValidState(s)) return { log: {}, notes: {}, theme: 'auto', ...s };
    }
  } catch (e) { storageOk = false; }
  return seed();
}

let state = load();

function saveLocal() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { storageOk = false; }
}

// Save everywhere: this browser, plus your Claude account when running as a Claude artifact.
function save(opts = {}) {
  saveLocal();
  if (opts.debounce) {
    clearTimeout(cloud.debounce);
    cloud.debounce = setTimeout(() => { cloud.debounce = null; syncCloud(); }, 800);
  } else {
    syncCloud();
  }
}

/* ================= Claude account storage (artifact only) ================= */
// Data lives in your private area: one "meta" doc (tasks, theme) + one doc per month (ticks, notes).
const cloud = { col: null, ready: false, last: {}, inflight: new Set(), dirty: new Set(), debounce: null, downloads: null };
const busy = () => cloud.inflight.size > 0 || cloud.dirty.size > 0 || cloud.debounce !== null;

function docsFromState() {
  const out = { meta: { v: 1, tasks: state.tasks, theme: state.theme } };
  const months = {};
  const m = k => months[k] || (months[k] = { log: {}, notes: {} });
  for (const [d, ids] of Object.entries(state.log)) m(d.slice(0, 7)).log[d] = ids;
  for (const [d, txt] of Object.entries(state.notes)) m(d.slice(0, 7)).notes[d] = txt;
  for (const [k, v] of Object.entries(months)) out['m-' + k] = v;
  return out;
}

function syncCloud() {
  if (!cloud.ready) return;
  const docs = docsFromState();
  for (const id of new Set([...Object.keys(docs), ...Object.keys(cloud.last)])) {
    const json = JSON.stringify(docs[id] ?? null);
    if (cloud.last[id] === json) continue;
    writeDoc(id, json);
  }
}

async function writeDoc(id, json) {
  if (cloud.inflight.has(id)) { cloud.dirty.add(id); return; }
  cloud.inflight.add(id);
  setSync('saving');
  let failed = false;
  try {
    if (json === 'null') { await cloud.col.doc(id).delete(); delete cloud.last[id]; }
    else { await cloud.col.doc(id).set(JSON.parse(json)); cloud.last[id] = json; }
  } catch (e) {
    failed = true;
    setSync(e && e.code === 'quota_exceeded' ? 'full' : 'error');
  }
  cloud.inflight.delete(id);
  if (cloud.dirty.delete(id)) syncCloud();
  if (!busy() && !failed) setSync('ok');
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function applySnap(snap) {
  const docs = {};
  for (const d of snap.docs) if (d.exists) docs[d.id] = JSON.parse(JSON.stringify(d.data()));
  const meta = docs.meta;
  if (meta && isValidState({ tasks: meta.tasks })) {
    const log = {}, notes = {};
    for (const [id, v] of Object.entries(docs)) {
      if (!id.startsWith('m-') || !v) continue;
      for (const [day, ids] of Object.entries(v.log || {}))
        if (DAY_RE.test(day) && Array.isArray(ids)) log[day] = ids.filter(x => typeof x === 'string');
      for (const [day, txt] of Object.entries(v.notes || {}))
        if (DAY_RE.test(day) && typeof txt === 'string') notes[day] = txt;
    }
    state.tasks = meta.tasks;
    if (['auto', 'light', 'dark'].includes(meta.theme)) state.theme = meta.theme;
    state.log = log;
    state.notes = notes;
    const j = $('journal');
    if (document.activeElement === j) { if (j.value.trim()) state.notes[viewDate] = j.value; else delete state.notes[viewDate]; }
    saveLocal();
    applyTheme();
    render();
  }
  // Remember what the store holds so we only write real changes.
  const mine = docsFromState();
  cloud.last = {};
  for (const id of Object.keys(docs)) cloud.last[id] = id in mine ? JSON.stringify(mine[id]) : '__stale__';
}

function setSync(s) {
  const n = $('syncStatus');
  if (!n) return;
  const text = {
    local: storageOk ? 'Saved in this browser' : 'Not saved — this browser blocks storage. Use Export backup.',
    connecting: 'Connecting to your Claude account…',
    slow: 'Can’t reach your Claude account yet — still trying',
    ok: 'Saved to your Claude account',
    saving: 'Saving…',
    error: 'Couldn’t save to your Claude account — changes kept in this browser',
    full: 'Your Claude storage for this app is full — export a backup',
  }[s];
  n.textContent = text || '';
  n.dataset.state = s;
}

async function initClaude() {
  for (let i = 0; i < 30 && !(window.claude && window.claude.use); i++) await new Promise(r => setTimeout(r, 100));
  if (!(window.claude && window.claude.use)) { setSync('local'); return; }
  setSync('connecting');

  window.claude.use('downloads').then(d => { cloud.downloads = d; }).catch(() => {});
  initDesktop();

  let db = null, user = null, uidv = null;
  try { [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]); } catch (e) {}
  try { uidv = user ? await user.id() : null; } catch (e) {}
  if (!db || !uidv) { setSync('local'); return; }

  cloud.col = db.collection('data/users/' + uidv);
  const slow = setTimeout(() => { if (!cloud.ready) setSync('slow'); }, 10000);
  cloud.col.onSnapshot(snap => {
    if (snap.metadata.fromCache) return;           // wait for the store's confirmed answer
    clearTimeout(slow);
    const first = !cloud.ready;
    cloud.ready = true;
    if (!first && (busy() || snap.metadata.hasPendingWrites)) return; // our own write echoing back
    applySnap(snap);
    if (!busy()) setSync('ok');
  }, () => { clearTimeout(slow); setSync('error'); });
}

async function initDesktop() {
  try {
    const desktop = await window.claude.use('desktop');
    const inst = desktop && desktop.install;
    if (!inst || desktop.fs) return;               // already running as the installed app
    const st = await inst.state();
    const btn = $('installBtn');
    if (st === 'available') {
      btn.textContent = 'Install as app';
      btn.hidden = false;
      btn.onclick = async () => { try { await inst.request(); } catch (e) {} };
    } else if (st === 'installed' && inst.open) {
      btn.textContent = 'Open the app';
      btn.hidden = false;
      btn.onclick = () => { try { inst.open(); } catch (e) {} };
    }
  } catch (e) { /* not available here */ }
}

function askConfirm(text, yesLabel = 'Delete') {
  return new Promise(resolve => {
    const d = $('confirmDialog');
    $('confirmText').textContent = text;
    $('confirmYes').textContent = yesLabel;
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true });
    d.showModal();
  });
}

/* ================= UI state ================= */
let viewDate = todayKey();
let calMonth = viewDate.slice(0, 7); // 'YYYY-MM'
let timer = null;                     // { id, endsAt, handle }
let dragId = null;
let editingId = null;

/* ================= Model helpers ================= */
const habits = () => state.tasks.filter(t => t.repeat);
const habitsOn = day => habits().filter(t => t.createdAt <= day);
const isDoneOn = (t, day) => t.repeat ? (state.log[day] || []).includes(t.id) : t.completedOn === day;
const findTask = id => state.tasks.find(t => t.id === id);

function tasksFor(day) {
  const today = todayKey();
  return state.tasks.filter(t =>
    t.repeat ? t.createdAt <= day
             : (t.completedOn ? t.completedOn === day : day === today));
}

function toggle(t, day) {
  if (t.repeat) {
    const arr = state.log[day] || (state.log[day] = []);
    const i = arr.indexOf(t.id);
    if (i >= 0) arr.splice(i, 1); else arr.push(t.id);
    if (!arr.length) delete state.log[day];
  } else {
    t.completedOn = t.completedOn ? null : day;
  }
  save();
  render();
}

function currentStreak(t) {
  let day = todayKey();
  if (!isDoneOn(t, day)) day = addDays(day, -1); // today not done yet: streak still alive
  let n = 0;
  while (day >= t.createdAt && isDoneOn(t, day)) { n++; day = addDays(day, -1); }
  return n;
}

function bestStreak(t) {
  let best = 0, run = 0, day = t.createdAt;
  const end = todayKey();
  while (day <= end) {
    if (isDoneOn(t, day)) { run++; if (run > best) best = run; } else run = 0;
    day = addDays(day, 1);
  }
  return best;
}

function monthRate(t) {
  const today = todayKey();
  let day = today.slice(0, 8) + '01';
  if (t.createdAt > day) day = t.createdAt;
  let total = 0, done = 0;
  while (day <= today) { total++; if (isDoneOn(t, day)) done++; day = addDays(day, 1); }
  return total ? Math.round((done / total) * 100) : 0;
}

/* ================= DOM helpers ================= */
const $ = id => document.getElementById(id);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ================= Rendering ================= */
const PROVERBS = [
  ['Übung macht den Meister.', 'Practice makes the master.'],
  ['Aller Anfang ist schwer.', 'Every beginning is hard.'],
  ['Steter Tropfen höhlt den Stein.', 'Constant dripping wears away the stone.'],
  ['Ohne Fleiß kein Preis.', 'No effort, no reward.'],
  ['Morgenstund hat Gold im Mund.', 'The morning hour has gold in its mouth.'],
  ['Rom wurde auch nicht an einem Tag erbaut.', 'Rome wasn’t built in a day either.'],
  ['In der Ruhe liegt die Kraft.', 'Strength lies in calm.'],
  ['Wer rastet, der rostet.', 'Whoever rests, rusts.'],
  ['Kommt Zeit, kommt Rat.', 'With time comes counsel.'],
  ['Langsam, aber sicher.', 'Slowly but surely.'],
];

function renderHeader() {
  const today = todayKey();
  $('dateText').textContent = longDate(viewDate);
  $('nextDay').disabled = viewDate >= today;
  $('todayBtn').hidden = viewDate === today;
  $('tasksHeading').textContent = viewDate === today ? 'Today’s Tasks' : `Tasks for ${shortDate(viewDate)}`;

  const d = fromKey(viewDate);
  const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
  const [de, en] = PROVERBS[dayOfYear % PROVERBS.length];
  const m = $('motto');
  m.replaceChildren(el('b', { text: de }), ` — ${en}`);
}

function fmtLeft(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function renderTasks() {
  const list = $('taskList');
  const items = tasksFor(viewDate);
  const isToday = viewDate === todayKey();
  list.replaceChildren();

  if (!items.length) {
    list.append(el('li', { class: 'empty', text: 'Nothing here yet. Add your first task.' }));
  }

  for (const t of items) {
    const done = isDoneOn(t, viewDate);
    const streak = t.repeat ? currentStreak(t) : 0;

    let timerBtn = null;
    if (t.timer > 0 && isToday && !done) {
      const running = timer && timer.id === t.id;
      timerBtn = el('button', {
        class: 'timer-btn' + (running ? ' running' : ''),
        'aria-label': running ? 'Stop timer' : `Start ${t.timer}-minute timer`,
        onclick: () => running ? (stopTimer(), render()) : startTimer(t),
      },
      running
        ? [el('span', { 'data-timer': t.id, text: fmtLeft(timer.endsAt - Date.now()) }), ' · stop']
        : `▶ ${t.timer}:00`);
    }

    const li = el('li', {
      class: 'task' + (done ? ' done' : ''),
      draggable: 'true',
      tabindex: '0',
      'data-id': t.id,
      ondragstart: e => { dragId = t.id; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); },
      ondragend: () => { dragId = null; clearDropMarks(); li.classList.remove('dragging'); },
      ondragover: e => {
        if (!dragId || dragId === t.id) return;
        e.preventDefault();
        const after = e.offsetY > li.offsetHeight / 2 || e.clientY > li.getBoundingClientRect().top + li.offsetHeight / 2;
        clearDropMarks();
        li.classList.add(after ? 'drop-after' : 'drop-before');
      },
      ondrop: e => {
        e.preventDefault();
        if (!dragId || dragId === t.id) return;
        const after = li.classList.contains('drop-after');
        moveTask(dragId, t.id, after);
      },
      onkeydown: e => {
        if (e.target !== li) return;
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const idx = items.indexOf(t);
          const other = items[idx + (e.key === 'ArrowUp' ? -1 : 1)];
          if (other) { moveTask(t.id, other.id, e.key === 'ArrowDown'); focusTask(t.id); }
        } else if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); toggle(t, viewDate); focusTask(t.id);
        }
      },
    },
      el('span', { class: 'grip', 'aria-hidden': 'true', text: '⋮⋮' }),
      el('button', {
        class: 'check', role: 'checkbox', 'aria-checked': String(done),
        'aria-label': `Mark “${t.title}” ${done ? 'not done' : 'done'}`,
        onclick: () => toggle(t, viewDate),
      }),
      el('div', { class: 'task-body', onclick: () => toggle(t, viewDate) },
        el('span', { class: 'task-title' }, t.title, !t.repeat ? el('span', { class: 'badge', text: 'once' }) : null),
        t.note ? el('span', { class: 'task-note', text: t.note }) : null),
      streak > 1 ? el('span', { class: 'streak', title: `${streak}-day streak`, text: `🔥 ${streak}` }) : null,
      timerBtn,
      el('button', { class: 'icon-btn', 'aria-label': `Edit “${t.title}”`, title: 'Edit', onclick: () => openDialog(t), text: '✎' }),
    );
    list.append(li);
  }

  const total = items.length;
  const doneCount = items.filter(t => isDoneOn(t, viewDate)).length;
  $('progressFill').style.width = total ? `${(doneCount / total) * 100}%` : '0';
  $('progressText').textContent = !total ? '' :
    doneCount === total ? 'All done — gut gemacht!' : `${doneCount} of ${total} done`;
}

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after').forEach(n => n.classList.remove('drop-before', 'drop-after'));
}
function focusTask(id) {
  const n = document.querySelector(`.task[data-id="${id}"]`);
  if (n) n.focus();
}

function moveTask(id, targetId, after) {
  const from = state.tasks.findIndex(t => t.id === id);
  if (from < 0) return;
  const [moved] = state.tasks.splice(from, 1);
  let to = state.tasks.findIndex(t => t.id === targetId);
  if (to < 0) { state.tasks.splice(from, 0, moved); return; }
  if (after) to++;
  state.tasks.splice(to, 0, moved);
  save();
  render();
}

function renderLedger() {
  const table = $('ledger');
  const today = todayKey();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const hs = habits();
  table.replaceChildren();

  if (!hs.length) {
    table.append(el('tr', {}, el('td', { class: 'habit-name', text: 'No habits yet — tick “Repeat every day” when adding a task.' })));
    return;
  }

  table.append(el('thead', {}, el('tr', {},
    el('th', { class: 'habit-name', scope: 'col', text: 'Habit' }),
    days.map(d => el('th', {
      scope: 'col', class: d === today ? 'today-col' : null, title: longDate(d),
      text: fromKey(d).toLocaleDateString('en-GB', { weekday: 'narrow' }),
    })),
    el('th', { scope: 'col', title: 'Current streak', text: 'Streak' }),
    el('th', { scope: 'col', title: 'Best streak', text: 'Best' }),
    el('th', { scope: 'col', title: 'This month', text: 'Month' }),
  )));

  const tbody = el('tbody');
  for (const t of hs) {
    tbody.append(el('tr', {},
      el('th', { class: 'habit-name', scope: 'row', text: t.title, style: 'font-variant: normal; letter-spacing: 0; color: var(--ink); font-size: 0.95rem; font-weight: 400;' }),
      days.map(d => {
        const on = isDoneOn(t, d);
        return el('td', {}, el('button', {
          class: 'tick' + (on ? ' on' : ''),
          disabled: d < t.createdAt,
          'aria-pressed': String(on),
          'aria-label': `${t.title}, ${longDate(d)}: ${on ? 'done' : 'not done'}`,
          title: longDate(d),
          onclick: () => toggle(t, d),
        }));
      }),
      el('td', { class: 'num', text: `${currentStreak(t)}d` }),
      el('td', { class: 'num', text: `${bestStreak(t)}d` }),
      el('td', { class: 'num', text: `${monthRate(t)}%` }),
    ));
  }
  table.append(tbody);
}

function renderCalendar() {
  const cal = $('calendar');
  const today = todayKey();
  const [y, m] = calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday-first

  $('calHeading').textContent = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  $('nextMonth').disabled = calMonth >= today.slice(0, 7);

  cal.replaceChildren();
  for (const d of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) cal.append(el('div', { class: 'cal-dow', text: d }));
  for (let i = 0; i < lead; i++) cal.append(el('div'));

  for (let n = 1; n <= daysInMonth; n++) {
    const day = `${calMonth}-${pad(n)}`;
    const hs = habitsOn(day);
    const future = day > today;
    let level = 0, label = 'no habits';
    if (!future && hs.length) {
      const done = hs.filter(t => isDoneOn(t, day)).length;
      const frac = done / hs.length;
      level = frac === 0 ? 0 : frac < 0.34 ? 1 : frac < 0.67 ? 2 : frac < 1 ? 3 : 4;
      label = `${done} of ${hs.length} habits done`;
    }
    cal.append(el('button', {
      class: `cal-day l${level}` + (day === today ? ' today' : '') + (day === viewDate ? ' selected' : ''),
      disabled: future,
      title: `${longDate(day)} — ${label}`,
      'aria-label': `${longDate(day)}, ${label}`,
      onclick: () => { viewDate = day; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
      text: String(n),
    }));
  }
}

function renderJournal() {
  const j = $('journal');
  if (document.activeElement !== j) j.value = state.notes[viewDate] || '';
  $('notesHeading').textContent = viewDate === todayKey() ? 'Notes of the Day' : `Notes for ${shortDate(viewDate)}`;
}

const hostTheme = document.documentElement.dataset.theme; // set by the Claude viewer, if any
function applyTheme() {
  const root = document.documentElement;
  if (state.theme !== 'auto') root.dataset.theme = state.theme;
  else if (hostTheme) root.dataset.theme = hostTheme;
  else delete root.dataset.theme;
  $('themeBtn').textContent = `Theme: ${state.theme[0].toUpperCase()}${state.theme.slice(1)}`;
}

function render() {
  renderHeader();
  renderTasks();
  renderLedger();
  renderCalendar();
  renderJournal();
}

/* ================= Timer ================= */
function startTimer(t) {
  stopTimer();
  timer = { id: t.id, endsAt: Date.now() + t.timer * 60000 };
  timer.handle = setInterval(tickTimer, 250);
  render();
}
function stopTimer() {
  if (timer) clearInterval(timer.handle);
  timer = null;
}
function tickTimer() {
  if (!timer) return;
  const left = timer.endsAt - Date.now();
  if (left <= 0) {
    const t = findTask(timer.id);
    stopTimer();
    chime();
    if (t) {
      if (!isDoneOn(t, todayKey())) toggle(t, todayKey()); else render();
      toast(`Time’s up — “${t.title}” is done.`);
    }
    return;
  }
  const span = document.querySelector(`[data-timer="${timer.id}"]`);
  if (span) span.textContent = fmtLeft(left);
}
function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t0 = ctx.currentTime + i * 0.22;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.18, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 1.2);
      o.connect(g).connect(ctx.destination);
      o.start(t0); o.stop(t0 + 1.25);
    });
  } catch (e) { /* audio not available */ }
}

/* ================= Add / edit dialog ================= */
const dialog = $('taskDialog');

function openDialog(t = null) {
  editingId = t ? t.id : null;
  $('dialogTitle').textContent = t ? 'Edit Task' : 'New Task';
  $('fTitle').value = t ? t.title : '';
  $('fNote').value = t ? (t.note || '') : '';
  $('fRepeat').checked = t ? t.repeat : true;
  $('fTimer').value = t ? (t.timer || 0) : 0;
  $('deleteBtn').hidden = !t;
  dialog.showModal();
  $('fTitle').focus();
}

$('taskForm').addEventListener('submit', e => {
  e.preventDefault();
  const title = $('fTitle').value.trim();
  if (!title) { $('fTitle').focus(); return; }
  const note = $('fNote').value.trim();
  const repeat = $('fRepeat').checked;
  const timerMin = Math.max(0, Math.min(240, Math.round(Number($('fTimer').value) || 0)));
  const today = todayKey();

  if (editingId) {
    const t = findTask(editingId);
    if (t) {
      if (t.repeat && !repeat) { t.completedOn = null; }
      if (!t.repeat && repeat) { t.createdAt = today; t.completedOn = null; }
      Object.assign(t, { title, note, repeat, timer: timerMin });
      if (timer && timer.id === t.id && !timerMin) stopTimer();
    }
  } else {
    state.tasks.push({ id: uid(), title, note, repeat, timer: timerMin, createdAt: today, completedOn: null });
    viewDate = today;
    calMonth = today.slice(0, 7);
  }
  save();
  dialog.close();
  render();
});

$('cancelBtn').addEventListener('click', () => dialog.close());

$('deleteBtn').addEventListener('click', async () => {
  const t = findTask(editingId);
  if (!t) return;
  const msg = t.repeat
    ? `Delete “${t.title}”? Its habit history will be removed too.`
    : `Delete “${t.title}”?`;
  if (!(await askConfirm(msg))) return;
  state.tasks = state.tasks.filter(x => x.id !== t.id);
  for (const [day, ids] of Object.entries(state.log)) {
    const rest = ids.filter(id => id !== t.id);
    if (rest.length) state.log[day] = rest; else delete state.log[day];
  }
  if (timer && timer.id === t.id) stopTimer();
  save();
  dialog.close();
  render();
  toast(`Deleted “${t.title}”.`);
});

/* ================= Wiring ================= */
$('addBtn').addEventListener('click', () => openDialog());
$('prevDay').addEventListener('click', () => { viewDate = addDays(viewDate, -1); calMonth = viewDate.slice(0, 7); render(); });
$('nextDay').addEventListener('click', () => {
  if (viewDate >= todayKey()) return;
  viewDate = addDays(viewDate, 1); calMonth = viewDate.slice(0, 7); render();
});
$('todayBtn').addEventListener('click', () => { viewDate = todayKey(); calMonth = viewDate.slice(0, 7); render(); });

function shiftMonth(n) {
  const [y, m] = calMonth.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  renderCalendar();
}
$('prevMonth').addEventListener('click', () => shiftMonth(-1));
$('nextMonth').addEventListener('click', () => shiftMonth(1));

$('journal').addEventListener('input', e => {
  const v = e.target.value;
  if (v.trim()) state.notes[viewDate] = v; else delete state.notes[viewDate];
  save({ debounce: true });
});

$('themeBtn').addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
  save();
  applyTheme();
});

$('exportBtn').addEventListener('click', async () => {
  const data = JSON.stringify(state, null, 2);
  const filename = `daybook-backup-${todayKey()}.json`;
  if (cloud.downloads) {
    try { await cloud.downloads.save({ filename, data }); toast('Backup saved.'); }
    catch (e) { toast(e && e.code === 'declined' ? 'Backup not saved.' : 'Saving files isn’t available here.'); }
    return;
  }
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Backup saved to your downloads.');
});

$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!isValidState(data)) throw new Error('bad file');
    if (!(await askConfirm('Replace all current tasks and habit history with this backup?', 'Replace'))) return;
    state = { log: {}, notes: {}, theme: 'auto', ...data };
    stopTimer();
    save();
    applyTheme();
    viewDate = todayKey();
    calMonth = viewDate.slice(0, 7);
    render();
    toast('Backup restored.');
  } catch (err) {
    toast('That file is not a Daybook backup.');
  }
});

// Roll over to the new day at midnight if the page stays open.
let lastToday = todayKey();
setInterval(() => {
  const t = todayKey();
  if (t !== lastToday) {
    if (viewDate === lastToday) { viewDate = t; calMonth = t.slice(0, 7); }
    lastToday = t;
    render();
  }
}, 30000);

saveLocal();
applyTheme();
render();
initClaude();
