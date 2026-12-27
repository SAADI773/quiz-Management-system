'use strict';
/* QuizArena front-end
   - Public site: home, rounds, team registration, join with room code, live team arena
   - Spectator: /watch/<CODE>
   - Host console: secret route injected by the server (window.__ADMIN_PORTAL__)
     Admin dashboard with quiz/room management, question bank CRUD,
     live controls, registrations and event settings.
   No credentials or secret paths are hard-coded in this file. */

const app = document.getElementById('app');
const dlg = document.getElementById('dlg');
const toastRoot = document.getElementById('toast-root');
const IS_PORTAL = window.__ADMIN_PORTAL__ === true;
const IS_VIEWER = window.__VIEWER_PORTAL__ === true;
const PORTAL_PATH = window.__ADMIN_PATH__ || '';
const VIEWER_ROOM = (window.__VIEWER_ROOM__ || '').toUpperCase();
const TEAM_KEY = 'quiz.team.token';
const TEAM_CODE_KEY = 'quiz.team.code';
const PORTAL_KEY = 'quiz.portal.token';
const PORTAL_EMAIL_KEY = 'quiz.portal.email';
const VIEWER_KEY = 'quiz.viewer.token';
const SOUND_KEY = 'quiz.sound';
const LETTERS = ['A', 'B', 'C', 'D'];
const ROUND_ICONS = ['🌍', '🔬', '🏛️', '📚', '🏆', '🧠', '🎯', '⚡'];

let siteInfo = {
  title: 'General Knowledge Quiz Competition',
  defaultQuestionTimeSec: 7,
  totalQuestions: 50,
  pendingRequestsCount: 0,
  event: { startAt: null, forceUnlock: false, unlocked: true, serverNow: Date.now() },
  rounds: [],
};
let clockOffset = 0; // serverNow - Date.now()
const nowServer = () => Date.now() + clockOffset;

/* ---------------- DOM helpers ---------------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}
function field(labelText, input, hint) {
  return h('label', null, labelText, input, hint ? h('span', { class: 'dim', style: 'font-weight:400;font-size:.82rem' }, hint) : null);
}
function textInput(attrs) { return h('input', { type: 'text', autocomplete: 'off', ...(attrs || {}) }); }
function showToast(message, kind) {
  if (!toastRoot) return;
  const el = h('div', { class: 'toast ' + (kind || '') }, message);
  toastRoot.append(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .2s'; setTimeout(() => el.remove(), 220); }, 3200);
}
function askConfirm(title, msg, okLabel, danger) {
  return new Promise((resolve) => {
    if (!dlg) return resolve(window.confirm(title + '\n' + msg));
    dlg.replaceChildren(h('div', null,
      h('h3', null, title), h('p', null, msg),
      h('div', { class: 'row', style: 'justify-content:flex-end' },
        h('button', { class: 'btn ghost', onclick: () => { dlg.close(); resolve(false); } }, 'Cancel'),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'gold'), onclick: () => { dlg.close(); resolve(true); } }, okLabel || 'Confirm'))));
    dlg.showModal();
  });
}
async function api(method, url, body, token) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body != null && method !== 'GET' ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) { const err = new Error(data.error || 'Request failed (' + r.status + ')'); err.status = r.status; throw err; }
  return data;
}

/* cleanup registry (intervals, SSE, listeners) */
const cleanups = [];
function every(fn, ms) { const id = setInterval(fn, ms); cleanups.push(() => clearInterval(id)); return id; }
function connectSSE(url, onMsg) {
  let es;
  try { es = new EventSource(url); } catch { return null; }
  es.onmessage = onMsg;
  es.onerror = () => { /* browser auto-reconnects; polling fallback covers gaps */ };
  cleanups.push(() => es.close());
  return es;
}
function stopAll() { cleanups.splice(0).forEach((f) => { try { f(); } catch { /* ignore */ } }); }

/* sound */
let audioCtx = null;
const isSoundOn = () => localStorage.getItem(SOUND_KEY) !== 'off';
function tone(freq, dur, delay) {
  if (!isSoundOn()) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = freq; o.type = 'triangle';
    const t = audioCtx.currentTime + (delay || 0);
    g.gain.setValueAtTime(0.07, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + dur);
  } catch { /* ignore */ }
}
const sfx = {
  lock: () => { tone(523, .1, 0); tone(659, .14, .07); },
  correct: () => { tone(523, .14, 0); tone(659, .14, .09); tone(784, .28, .18); },
  wrong: () => { tone(240, .2, 0); tone(185, .28, .14); },
  win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, .26, i * .11)),
};
function soundButton() {
  const btn = h('button', { class: 'btn ghost sm icon-btn', title: 'Toggle sound', 'aria-label': 'Toggle sound' }, isSoundOn() ? '🔊' : '🔇');
  btn.addEventListener('click', () => {
    localStorage.setItem(SOUND_KEY, isSoundOn() ? 'off' : 'on');
    btn.textContent = isSoundOn() ? '🔊' : '🔇';
  });
  return btn;
}
const pad2 = (n) => String(n).padStart(2, '0');
const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString() : '—');
const statusPill = (s) => h('span', { class: 'pill ' + (s || '') }, s || '—');

/* ---------------- Shells ---------------- */
function brand(href, badge) {
  return h('a', { class: 'brand', href },
    h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
    h('span', null, 'Quiz', h('em', null, 'Arena'),
      badge ? h('span', { class: 'pill custom', style: 'margin-left:8px;vertical-align:middle' }, badge) : null));
}
function publicHeader(active) {
  const link = (href, label, key) => h('li', null, h('a', { href, class: 'nav-link' + (active === key ? ' active' : '') }, label));
  return h('header', { class: 'site-header' }, h('div', { class: 'header-inner' },
    brand('#home'),
    h('nav', { class: 'site-nav', 'aria-label': 'Main' }, h('ul', { class: 'nav-links', style: 'list-style:none;margin:0;padding:0' },
      link('#home', 'Home', 'home'), link('#join', 'Join Quiz', 'join'),
      link('#watch', 'Watch Live', 'watch'), link('#results', '🏆 Results', 'results'),
      link('#register', 'Register Team', 'register'))),
    h('div', { class: 'header-actions' }, soundButton(),
      h('a', { class: 'btn gold sm', href: '#join' }, '▶ Join with Code'))));
}
function publicFooter() {
  return h('footer', { class: 'site-footer' }, h('div', { class: 'container' },
    h('div', { class: 'footer-grid three' },
      h('div', { class: 'footer-col' }, brand('#home'),
        h('p', { class: 'footer-desc' }, 'Real-time two-team MCQ competitions with live scoring and a host-controlled arena.')),
      h('div', { class: 'footer-col' }, h('h4', null, 'Play'), h('ul', null,
        h('li', null, h('a', { href: '#join' }, 'Join with room code')),
        h('li', null, h('a', { href: '#watch' }, 'Watch as spectator')),
        h('li', null, h('a', { href: '#results' }, '🏆 Results (Quiz · Speech · Naat)')),
        h('li', null, h('a', { href: '#register' }, 'Register your team')))),
      h('div', { class: 'footer-col' }, h('h4', null, 'Format'), h('ul', null,
        h('li', null, siteInfo.rounds.length + ' knowledge rounds'),
        h('li', null, siteInfo.defaultQuestionTimeSec + '-second countdown'),
        h('li', null, '4 options (A–D) per question'),
        h('li', null, 'Live real-time sync')))),
    h('div', { class: 'footer-bottom' },
      h('span', null, '© ' + new Date().getFullYear() + ' QuizArena. All rights reserved.'),
      h('span', null, 'Built for fast, fair, head-to-head competitions'))));
}
function mountPublic(active, content) {
  app.replaceChildren(publicHeader(active), h('main', { class: 'main fade-up' }, content), publicFooter());
  window.scrollTo({ top: 0 });
}
function mountPortal(content, rightExtra) {
  const header = h('header', { class: 'site-header' }, h('div', { class: 'header-inner' },
    brand(PORTAL_PATH || '#overview', 'Admin Dashboard'),
    rightExtra || h('div', { class: 'header-actions' }, soundButton(), h('a', { class: 'btn ghost sm', href: '/' }, 'Public Site'))));
  app.replaceChildren(header, h('main', { class: 'main fade-up' }, content));
}
function loadingView(text) {
  return h('div', { class: 'wrap narrow center' }, h('p', { class: 'eyebrow' }, 'QuizArena'), h('h1', { style: 'margin-top:14px' }, text || 'Loading…'));
}
function errorCard(message, retryHash) {
  return h('div', { class: 'wrap narrow' }, h('div', { class: 'card stack' },
    h('h2', null, 'Something went wrong'), h('p', { class: 'error' }, message),
    retryHash ? h('a', { class: 'btn gold', href: retryHash }, 'Try again') : null));
}

/* ---------------- Public: home ---------------- */
async function loadSiteInfo() {
  try {
    const d = await api('GET', '/api/info');
    siteInfo = { ...siteInfo, ...d };
    if (d.event && d.event.serverNow) clockOffset = d.event.serverNow - Date.now();
  } catch { /* keep defaults */ }
}
function countdownParts(startAt) {
  const diff = (Date.parse(startAt || '') || 0) - nowServer();
  const s = Math.floor(Math.max(0, diff) / 1000);
  return { diff, days: Math.floor(s / 86400), hours: Math.floor((s % 86400) / 3600), mins: Math.floor((s % 3600) / 60), secs: s % 60 };
}
function fmtEventDate(startAt) {
  const ts = Date.parse(startAt || '');
  if (!Number.isFinite(ts)) return '';
  try {
    return new Date(ts).toLocaleString('en-GB', {
      timeZone: 'Asia/Karachi', day: 'numeric', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit', hour12: true,
    }) + ' PKT';
  } catch { return fmtDate(ts); }
}
/* Big simple countdown card: "Event starts in HH : MM : SS" (+ days if >24h).
   Ticks every second via the cleanup registry; stops cleanly at zero. */
function eventCountdownCard(ev) {
  const target = fmtEventDate(ev && ev.startAt);
  const label = h('p', { class: 'event-countdown-label' }, '⏳ Event starts in');
  const boxes = h('div', { class: 'countdown-bar big', role: 'timer', 'aria-label': 'Time left until the event starts' });
  const sub = h('p', { class: 'muted event-countdown-sub' }, target ? '📅 ' + target : '');
  const paint = () => {
    const t = countdownParts(ev && ev.startAt);
    if (t.diff <= 0) {
      label.textContent = '🎉 Event time has arrived!';
      boxes.replaceChildren(...[['Hours', 0], ['Minutes', 0], ['Seconds', 0]]
        .map(([l, v]) => h('div', { class: 'cd-box' }, h('strong', null, pad2(v)), h('span', null, l))));
      return false;
    }
    const parts = t.days > 0
      ? [['Days', t.days], ['Hours', t.hours], ['Minutes', t.mins], ['Seconds', t.secs]]
      : [['Hours', t.hours], ['Minutes', t.mins], ['Seconds', t.secs]];
    boxes.replaceChildren(...parts.map(([l, v]) =>
      h('div', { class: 'cd-box' }, h('strong', null, pad2(v)), h('span', null, l))));
    return true;
  };
  if (paint()) {
    const id = every(() => { if (!paint()) clearInterval(id); }, 1000);
  }
  return h('div', { class: 'event-countdown card' }, label, boxes, sub);
}

/* ---------------- Results helpers (Quiz / Speech / Naat / ...) ---------------- */
const RESULT_CATEGORY_ORDER = ['quiz', 'speech', 'naat'];
const RESULT_CATEGORY_ICONS = { quiz: '🧠', speech: '🎤', naat: '🌙' };
function resultCategoryIcon(category) {
  return RESULT_CATEGORY_ICONS[String(category || '').trim().toLowerCase()] || '🏆';
}
function sortResultsClient(list) {
  const rank = (c) => {
    const i = RESULT_CATEGORY_ORDER.indexOf(String(c || '').trim().toLowerCase());
    return i === -1 ? RESULT_CATEGORY_ORDER.length : i;
  };
  return [...(list || [])].sort((a, b) =>
    rank(a.category) - rank(b.category) ||
    String(a.category || '').localeCompare(String(b.category || '')) ||
    (Number(a.position) || 99) - (Number(b.position) || 99) ||
    (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}
function groupResults(list) {
  const groups = [];
  const byKey = new Map();
  for (const r of sortResultsClient(list)) {
    const key = String(r.category || 'Other').trim().toLowerCase();
    if (!byKey.has(key)) { const g = { category: r.category || 'Other', items: [] }; byKey.set(key, g); groups.push(g); }
    byKey.get(key).items.push(r);
  }
  return groups;
}
function positionLabel(p) {
  const n = Number(p) || 0;
  if (n === 1) return '🥇 1st';
  if (n === 2) return '🥈 2nd';
  if (n === 3) return '🥉 3rd';
  return '#' + n;
}
function resultRow(r) {
  return h('div', { class: 'result-row pos-' + (Number(r.position) || 0) },
    h('span', { class: 'position-badge pos-' + (Number(r.position) || 0) }, positionLabel(r.position)),
    h('div', { class: 'result-main' },
      h('strong', null, r.name || ''),
      r.teamOrInstitution ? h('div', { class: 'muted result-sub' }, r.teamOrInstitution) : null,
      r.remarks ? h('div', { class: 'muted result-sub' }, r.remarks) : null),
    r.score ? h('span', { class: 'result-score' }, String(r.score)) : null);
}
function resultsGroupsView(results) {
  return h('div', { class: 'results-grid' }, ...groupResults(results).map((g) =>
    h('section', { class: 'card stack result-category' },
      h('h2', null, resultCategoryIcon(g.category) + ' ' + g.category + ' Results'),
      h('div', { class: 'stack-sm' }, ...g.items.map(resultRow)))));
}
function renderHome() {
  const ev = siteInfo.event || {};
  const locked = ev.startAt && !ev.unlocked && !ev.forceUnlock;
  const showCountdown = !!ev.startAt && Date.parse(ev.startAt) > nowServer();

  const preview = h('div', { class: 'preview-card', 'aria-hidden': 'true' },
    h('div', { class: 'preview-top' }, h('span', { class: 'pill running' }, '● Live'), h('span', { class: 'muted' }, 'Question 12 / ' + siteInfo.totalQuestions)),
    h('div', { class: 'preview-teams' },
      h('div', { class: 'mini-score t1' }, 'Falcons · 8'), h('div', { class: 'mini-score t2' }, 'Titans · 7')),
    h('div', { class: 'preview-timer-bar' }, h('i', { style: 'width:62%' })),
    h('p', { class: 'preview-q' }, 'Which planet is known as the Red Planet?'),
    h('div', { class: 'preview-opts' },
      ...['Venus', 'Mars', 'Jupiter', 'Saturn'].map((o, i) =>
        h('div', { class: 'preview-opt ' + 'abcd'[i] + (i === 1 ? ' picked' : '') }, h('b', null, LETTERS[i]), o))),
    h('div', { class: 'preview-foot muted' }, siteInfo.defaultQuestionTimeSec + ' seconds · fastest correct answer wins the point'));

  const hero = h('section', { class: 'landing-hero' }, h('div', { class: 'container hero-grid' },
    h('div', { class: 'hero-copy' },
      h('span', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), locked ? 'Launching soon' : 'Live two-team quiz'),
      h('h1', null, siteInfo.title, h('br'), h('span', { class: 'grad-text' }, 'Head to head. Seconds to answer.')),
      h('p', { class: 'lead' }, 'Two teams, ' + siteInfo.totalQuestions + ' MCQs across ' + siteInfo.rounds.length +
        ' rounds, and a ' + siteInfo.defaultQuestionTimeSec + '-second countdown on every question. Join with the room code your host gives you.'),
      showCountdown ? eventCountdownCard(ev) : null,
      h('div', { class: 'hero-cta', style: 'margin-top:22px' },
        h('a', { class: 'btn gold lg', href: '#join' }, '▶ Join Quiz'),
        h('a', { class: 'btn ghost lg', href: '#watch' }, '👀 Watch Live'),
        h('a', { class: 'btn ghost lg', href: '#results' }, '🏆 Results'),
        h('a', { class: 'btn ghost lg', href: '#register' }, 'Register Team')),
      h('div', { class: 'hero-meta' },
        h('span', null, '⏱ ' + siteInfo.defaultQuestionTimeSec + 's per question'),
        h('span', null, '❓ ' + siteInfo.totalQuestions + ' questions'),
        h('span', null, '👥 2 teams'))),
    preview));

  const stats = h('div', { class: 'container' }, h('div', { class: 'stats-strip' },
    ...[[siteInfo.defaultQuestionTimeSec + 's', 'Question timer'], [String(siteInfo.totalQuestions), 'Questions per game'],
        [String(siteInfo.rounds.length), 'Knowledge rounds'], ['2', 'Teams battle']]
      .map(([n, l]) => h('div', { class: 'stat-box' }, h('strong', null, n), h('span', null, l)))));

  const resultsPreviewBody = h('div', { class: 'stack-sm' },
    h('p', { class: 'muted center', style: 'margin:0' }, 'Results will be announced soon.'));
  const resultsPreview = h('section', { class: 'section', id: 'results-preview', style: 'padding-bottom:0' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' }, h('h2', null, '🏆 Results'),
        h('p', null, 'Quiz · Speech · Naat — winners and positions')),
      h('div', { class: 'card stack' }, resultsPreviewBody,
        h('div', { class: 'row', style: 'justify-content:center' },
          h('a', { class: 'btn gold', href: '#results' }, 'View Full Results Dashboard')))));
  api('GET', '/api/results').then((d) => {
    const results = d.results || [];
    if (!results.length) return;
    resultsPreviewBody.replaceChildren(...groupResults(results).map((g) =>
      h('div', { class: 'stack-sm' },
        h('h3', { style: 'margin:6px 0 2px' }, resultCategoryIcon(g.category) + ' ' + g.category),
        ...g.items.slice(0, 3).map(resultRow))));
  }).catch(() => { /* keep empty-state text */ });

  const rounds = h('section', { class: 'section', id: 'rounds' }, h('div', { class: 'container' },
    h('div', { class: 'section-head' }, h('h2', null, 'Quiz Rounds'),
      h('p', null, siteInfo.rounds.length + ' rounds · ' + siteInfo.totalQuestions + ' questions · ' + siteInfo.defaultQuestionTimeSec + '-second countdown')),
    h('div', { class: 'rounds-grid' }, ...siteInfo.rounds.map((r, i) =>
      h('div', { class: 'round-card' },
        h('div', { class: 'round-icon' }, ROUND_ICONS[i] || '📋'),
        h('h3', null, r.name), h('p', null, r.description || ''),
        h('div', { class: 'row' }, h('span', { class: 'pill' }, r.total + ' questions'),
          h('span', { class: 'pill custom' }, 'Round ' + (i + 1))))))));

  const steps = h('section', { class: 'section', style: 'padding-top:0' }, h('div', { class: 'container' },
    h('div', { class: 'section-head' }, h('h2', null, 'How it works'), h('p', null, 'From room code to champion in four steps')),
    h('div', { class: 'steps-grid' }, ...[
      ['Get the code', 'Your host creates a quiz room and shares the 6-character room code with both teams.'],
      ['Join your team', 'Enter the code and your exact team name. Both teams must join before the quiz starts.'],
      ['Answer fast', 'Each MCQ gives you ' + siteInfo.defaultQuestionTimeSec + ' seconds. Pick A, B, C or D before time runs out.'],
      ['Win the arena', 'Correct answers score points, live on the scoreboard. Highest score at the end wins.'],
    ].map(([t, d], i) => h('div', { class: 'step-card' }, h('div', { class: 'step-num' }, String(i + 1)), h('h3', null, t), h('p', null, d))))));

  const cta = h('section', { class: 'section', style: 'padding-top:0' }, h('div', { class: 'container' },
    h('div', { class: 'cta-banner card' }, h('h2', null, 'Ready to play?'),
      h('p', null, 'Have your room code ready, or register your team for the next match.'),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('a', { class: 'btn gold lg', href: '#join' }, 'Join with Code'),
        h('a', { class: 'btn ghost lg', href: '#register' }, 'Register Team')))));

  mountPublic('home', h('div', null, hero, stats, resultsPreview, rounds, steps, cta));
}

/* ---------------- Public: join / watch / register ---------------- */
function renderJoin() {
  const code = textInput({ class: 'code-input', maxlength: 6, placeholder: 'ABC123', 'aria-label': 'Room code' });
  const team = textInput({ maxlength: 30, placeholder: 'e.g. Falcons' });
  const err = h('p', { class: 'error', role: 'alert' });
  const savedCode = localStorage.getItem(TEAM_CODE_KEY);
  const submit = async () => {
    err.textContent = '';
    const c = code.value.trim().toUpperCase(), name = team.value.trim();
    if (c.length !== 6) { err.textContent = 'Enter the 6-character room code.'; return; }
    if (name.length < 2) { err.textContent = 'Enter your team name (exactly as registered).'; return; }
    try {
      const d = await api('POST', '/api/join', { code: c, teamName: name });
      localStorage.setItem(TEAM_KEY, d.token);
      localStorage.setItem(TEAM_CODE_KEY, d.code);
      showToast('Joined room ' + d.code + ' as ' + name, 'ok'); sfx.lock();
      location.hash = 'team';
    } catch (e) { err.textContent = e.message; }
  };
  code.addEventListener('input', () => { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  [code, team].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
  mountPublic('join', h('div', { class: 'wrap narrow' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, 'Join Dashboard'),
      h('h1', null, 'Join your quiz'), h('p', null, 'Enter the room code from your host and your exact team name.')),
    h('div', { class: 'card stack' },
      field('Room code', code), field('Team name', team), err,
      h('button', { class: 'btn gold lg full', onclick: submit }, '▶ Join Room'),
      savedCode && localStorage.getItem(TEAM_KEY)
        ? h('a', { class: 'btn ghost full', href: '#team' }, '↩ Rejoin room ' + savedCode + ' (saved on this device)') : null,
      h('p', { class: 'muted center', style: 'margin:0' }, 'Just watching? ', h('a', { href: '#watch' }, 'Join as spectator')))));
  code.focus();
}
function renderWatch() {
  const code = textInput({ class: 'code-input', maxlength: 6, placeholder: 'ABC123', 'aria-label': 'Room code' });
  const err = h('p', { class: 'error', role: 'alert' });
  const submit = () => {
    const c = code.value.trim().toUpperCase();
    if (c.length !== 6) { err.textContent = 'Enter the 6-character room code.'; return; }
    location.href = '/watch/' + c;
  };
  code.addEventListener('input', () => { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  mountPublic('watch', h('div', { class: 'wrap narrow' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, 'Spectator Mode'),
      h('h1', null, 'Watch live'), h('p', null, 'Enter a room code to watch the match and live scoreboard.')),
    h('div', { class: 'card stack' }, field('Room code', code), err,
      h('button', { class: 'btn gold lg full', onclick: submit }, '👀 Watch Room'))));
  code.focus();
}
function renderRegister() {
  const teamName = textInput({ maxlength: 30, placeholder: 'Falcons' });
  const captain = textInput({ maxlength: 40, placeholder: 'Your name' });
  const contact = textInput({ maxlength: 60, placeholder: 'Email or WhatsApp number' });
  const note = h('textarea', { maxlength: 200, placeholder: 'Class / department / anything the host should know (optional)' });
  const err = h('p', { class: 'error', role: 'alert' });
  const done = h('div', { class: 'stack' });
  const submit = async () => {
    err.textContent = '';
    try {
      const d = await api('POST', '/api/register-request', {
        teamName: teamName.value.trim(), captainName: captain.value.trim(),
        contact: contact.value.trim(), note: note.value.trim(),
      });
      showToast('Registration request sent', 'ok'); sfx.correct();
      done.replaceChildren(h('div', { class: 'status-banner good' },
        '✅ Request received for team “' + d.registration.teamName + '” — status: pending. The host will approve it from the admin dashboard.'));
      [teamName, captain, contact, note].forEach((i) => { i.value = ''; });
    } catch (e) { err.textContent = e.message; }
  };
  mountPublic('register', h('div', { class: 'wrap narrow' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, 'Team Registration'),
      h('h1', null, 'Register your team'), h('p', null, 'Send a request and the host will approve it before your match.')),
    h('div', { class: 'card stack' },
      field('Team name *', teamName), field('Captain name *', captain),
      field('Contact (email / WhatsApp) *', contact), field('Note', note), err, done,
      h('button', { class: 'btn gold lg full', onclick: submit }, 'Send Registration Request'))));
}

/* ---------------- Public: results dashboard ---------------- */
async function renderResults() {
  mountPublic('results', h('div', { class: 'wrap' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, '🏆 Results Dashboard'),
      h('h1', null, 'Results'), h('p', null, 'Quiz · Speech · Naat — winners and positions')),
    loadingView('Loading results…')));
  let results = [], event = siteInfo.event || {};
  try {
    const d = await api('GET', '/api/results');
    results = d.results || [];
    if (d.event) event = d.event;
  } catch (e) {
    mountPublic('results', errorCard(e.message, '#results'));
    return;
  }
  const showCountdown = event && event.startAt && Date.parse(event.startAt) > nowServer();
  mountPublic('results', h('div', { class: 'wrap' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, '🏆 Results Dashboard'),
      h('h1', null, 'Results'), h('p', null, 'Quiz · Speech · Naat — winners and positions')),
    showCountdown ? h('div', { style: 'max-width:640px;margin:0 auto 22px' }, eventCountdownCard(event)) : null,
    results.length
      ? resultsGroupsView(results)
      : h('div', { class: 'card stack center' },
          h('h2', null, '⏳ Results will be announced soon.'),
          h('p', { class: 'muted', style: 'margin:0' },
            'Quiz, Speech and Naat results will appear here as soon as the host publishes them.'),
          h('div', { class: 'row', style: 'justify-content:center' },
            h('a', { class: 'btn ghost', href: '#home' }, 'Back to Home')))));
}

/* ---------------- Live arena (team + viewer) ---------------- */
function scoreboard(teams, myTeamId) {
  const sorted = [...teams].sort((a, b) => b.score - a.score);
  return h('div', { class: 'arena-hud' }, h('div', { class: 'arena-score-pair' },
    ...teams.map((t, i) => h('div', { class: 'hud-team t' + (i + 1) + (t.id === myTeamId ? ' me' : '') },
      h('div', null, h('strong', null, t.name), t.id === myTeamId ? h('span', { class: 'pill custom', style: 'margin-left:8px' }, 'You') : null,
        h('div', { class: 'muted', style: 'font-size:.82rem' },
          t.answered + ' answered' + (t.answeredCurrent ? ' · answered this one ✓' : ''))),
      h('div', { class: 'pts' }, String(t.score))))),
    sorted.length === 2 && sorted[0].score !== sorted[1].score
      ? h('p', { class: 'muted center', style: 'margin:10px 0 0' }, '🏆 ' + sorted[0].name + ' is leading')
      : null);
}
function arenaView(state, opts) {
  /* opts: { myTeamId, onAnswer(optionIndex), readOnly } */
  const room = state.room, q = state.currentQuestion;
  const wrap = h('div', { class: 'wrap' });
  wrap.append(h('div', { class: 'row between', style: 'margin-bottom:16px' },
    h('div', { class: 'row' }, h('span', { class: 'codechip' }, room.code), statusPill(room.status),
      room.name ? h('strong', null, room.name) : null),
    h('span', { class: 'muted' }, 'Question ' + Math.max(0, room.currentIndex + 1) + ' / ' + room.totalQuestions)));
  wrap.append(scoreboard(state.teams || [], opts.myTeamId));

  if (room.status === 'lobby') {
    const expected = room.expectedTeams || [];
    wrap.append(h('div', { class: 'card stack', style: 'margin-top:18px' },
      h('h2', null, 'Waiting in the lobby…'),
      h('p', { class: 'muted', style: 'margin:0' }, 'The host will start the quiz when both teams have joined. Share the room code with the other team.'),
      h('div', { class: 'slots' }, ...[0, 1].map((i) => {
        const t = (state.teams || [])[i];
        return h('div', { class: 'slot t' + (i + 1) + (t ? ' filled' : '') },
          h('small', null, 'Team ' + (i + 1)), h('strong', null, t ? t.name : (expected[i] || 'Waiting…')),
          h('span', { class: 'muted' }, t ? '✅ Joined' : '⏳ Not joined yet'));
      }))));
    return wrap;
  }
  if (room.status === 'finished' || !q) {
    const sorted = [...(state.teams || [])].sort((a, b) => b.score - a.score);
    const tie = sorted.length === 2 && sorted[0].score === sorted[1].score;
    wrap.append(h('div', { style: 'margin-top:18px' },
      h('p', { class: 'verdict' }, tie ? '🤝 It is a tie!' : '🏆 ' + (sorted[0] ? sorted[0].name : '') + ' wins the quiz!'),
      h('div', { class: 'podium-wrap' }, ...(state.teams || []).map((t, i) =>
        h('div', { class: 'score-card t' + (i + 1) + (!tie && sorted[0] && t.id === sorted[0].id ? ' win' : '') },
          h('div', { class: 'badge' }, !tie && sorted[0] && t.id === sorted[0].id ? '🏆 Champion' : 'Team ' + (i + 1)),
          h('div', { class: 'name' }, t.name),
          h('div', { class: 'big-num' }, String(t.score), h('small', null, ' pts')),
          h('div', { class: 'sub' }, t.answered + ' questions answered')))),
      h('div', { class: 'row', style: 'justify-content:center;margin-top:20px' },
        h('a', { class: 'btn gold', href: opts.readOnly ? '/' : '#home' }, 'Back to Home'))));
    return wrap;
  }

  const isReview = room.questionPhase === 'review';
  const myPick = q.myOptionIndex != null ? q.myOptionIndex : null;
  const timerNum = h('span', { id: 'arena-timer-num' }, String(q.timeSec || room.questionTimeSec));
  const timerBar = h('i', { id: 'arena-timer-bar', style: 'width:100%' });
  const stage = h('div', { class: 'question-stage', style: 'margin-top:18px' },
    h('div', { class: 'stage-top' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'q-num' }, 'Question ' + q.number + ' · ' + (q.roundName || '')),
        h('span', { class: 'muted', style: 'font-size:.86rem' },
          isReview ? 'Answer revealed — waiting for the host' : 'Pick one option before time runs out')),
      h('div', { class: 'ring-timer' + (isReview ? ' locked' : ''), 'aria-label': 'Time left' },
        h('div', { class: 'val' }, isReview ? '✓' : timerNum))),
    h('div', { class: 'timer-strip' }, timerBar),
    h('h2', { class: 'q-prompt' }, q.q),
    h('div', { class: 'mcq-grid' }, ...(q.options || []).map((opt, i) => {
      let cls = 'opt-btn k' + i, tag = null;
      if (isReview && q.correctIndex === i) { cls += ' correct'; tag = '✓ Correct'; }
      else if (isReview && myPick === i) { cls += ' wrong'; tag = '✗ Your pick'; }
      else if (myPick === i) { cls += ' selected'; tag = '✓ Locked in'; }
      else if (isReview || myPick != null) cls += ' dimmed';
      const btn = h('button', { class: cls, disabled: opts.readOnly || isReview || myPick != null },
        h('span', { class: 'opt-key' }, LETTERS[i]), h('span', null, opt),
        tag ? h('span', { class: 'opt-tag' }, tag) : null);
      if (!opts.readOnly && opts.onAnswer) btn.addEventListener('click', () => opts.onAnswer(i));
      return btn;
    })));
  if (!opts.readOnly && myPick != null && !isReview) {
    stage.append(h('div', { class: 'status-banner wait', style: 'margin-top:16px' }, '🔒 Answer locked in. Waiting for the other team / host…'));
  }
  if (isReview && !opts.readOnly && myPick != null) {
    stage.append(h('div', { class: 'status-banner ' + (q.myCorrect ? 'good' : 'bad'), style: 'margin-top:16px' },
      q.myCorrect ? '🎉 Correct! Well played.' : '❌ Not this time — correct answer is highlighted.'));
  }
  wrap.append(stage);
  return wrap;
}
function startArenaTimer(state) {
  const room = state.room;
  if (room.status !== 'running' || room.questionPhase !== 'active' || !room.questionDeadline) return;
  const totalMs = Math.max(1000, room.questionDeadline - (room.questionStartedAt || room.questionDeadline - 7000));
  const tick = () => {
    const num = document.getElementById('arena-timer-num');
    const bar = document.getElementById('arena-timer-bar');
    if (!num && !bar) return;
    const left = Math.max(0, room.questionDeadline - nowServer());
    if (num) num.textContent = String(Math.ceil(left / 1000));
    if (bar) {
      bar.style.width = Math.max(0, Math.min(100, (left / totalMs) * 100)) + '%';
      bar.style.background = left / totalMs > .5 ? 'var(--gold)' : left / totalMs > .25 ? '#f97316' : 'var(--bad)';
    }
  };
  tick(); every(tick, 150);
}

async function renderTeam() {
  const token = localStorage.getItem(TEAM_KEY);
  if (!token) { location.hash = 'join'; return; }
  mountPublic('join', loadingView('Loading your match…'));
  let state = null, lastPhase = '';
  const paint = () => {
    if (!state) return;
    if (state.room.questionPhase === 'review' && lastPhase === 'active' && state.currentQuestion && state.currentQuestion.myOptionIndex != null) {
      if (state.currentQuestion.myCorrect) sfx.correct(); else sfx.wrong();
    }
    if (state.room.status === 'finished' && lastPhase !== 'finished') sfx.win();
    lastPhase = state.room.status === 'finished' ? 'finished' : state.room.questionPhase;
    mountPublic('join', arenaView(state, {
      myTeamId: state.team && state.team.id,
      onAnswer: async (i) => {
        try {
          const d = await api('POST', '/api/team/answer', { questionId: state.currentQuestion.id, optionIndex: i }, token);
          state = d.state; if (state.room.serverNow) clockOffset = state.room.serverNow - Date.now();
          sfx.lock(); paint();
        } catch (e) { showToast(e.message, 'err'); refresh(); }
      },
    }));
    startArenaTimer(state);
  };
  const refresh = async () => {
    try {
      state = await api('GET', '/api/team/state', null, token);
      if (state.room.serverNow) clockOffset = state.room.serverNow - Date.now();
      paint();
    } catch (e) {
      if (e.status === 401) {
        localStorage.removeItem(TEAM_KEY); localStorage.removeItem(TEAM_CODE_KEY);
        showToast('Team session ended — join again with the room code.', 'err');
        location.hash = 'join';
      }
    }
  };
  await refresh();
  if (state) {
    connectSSE('/api/events?role=team&token=' + encodeURIComponent(token), () => refresh());
    every(refresh, 4000); // fallback if SSE drops
  }
}

async function renderViewer() {
  const saved = sessionStorage.getItem(VIEWER_KEY + '.' + VIEWER_ROOM);
  const showJoin = (msg) => {
    const name = textInput({ maxlength: 30, placeholder: 'Your name (optional)' });
    const vcode = textInput({ maxlength: 20, placeholder: 'Only if the host set one' });
    const err = h('p', { class: 'error', role: 'alert' }, msg || '');
    const submit = async () => {
      try {
        const d = await api('POST', '/api/viewer/join', {
          code: VIEWER_ROOM, displayName: name.value.trim() || 'Viewer', viewerCode: vcode.value.trim(),
        });
        sessionStorage.setItem(VIEWER_KEY + '.' + VIEWER_ROOM, d.token);
        startViewer(d.token, d.state);
      } catch (e) { err.textContent = e.message; }
    };
    app.replaceChildren(
      h('header', { class: 'site-header' }, h('div', { class: 'header-inner' }, brand('/', 'Spectator'),
        h('div', { class: 'header-actions' }, soundButton(), h('a', { class: 'btn ghost sm', href: '/' }, 'Home')))),
      h('main', { class: 'main' }, h('div', { class: 'wrap narrow' },
        h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, 'Spectator Mode'),
          h('h1', null, 'Watch room ' + VIEWER_ROOM), h('p', null, 'Live questions, timer and scoreboard — no answering needed.')),
        h('div', { class: 'card stack' }, field('Display name', name), field('Viewer access code', vcode), err,
          h('button', { class: 'btn gold lg full', onclick: submit }, '👀 Start Watching')))));
  };
  const startViewer = (token, initial) => {
    stopAll();
    let state = initial || null;
    const paint = () => {
      if (!state) return;
      app.replaceChildren(
        h('header', { class: 'site-header' }, h('div', { class: 'header-inner' }, brand('/', 'Spectator'),
          h('div', { class: 'header-actions' }, soundButton(), h('a', { class: 'btn ghost sm', href: '/' }, 'Home')))),
        h('main', { class: 'main fade-up' }, arenaView(state, { readOnly: true })));
      startArenaTimer(state);
    };
    const refresh = async () => {
      try {
        state = await api('GET', '/api/viewer/state', null, token);
        if (state.room.serverNow) clockOffset = state.room.serverNow - Date.now();
        paint();
      } catch (e) { if (e.status === 401) { sessionStorage.removeItem(VIEWER_KEY + '.' + VIEWER_ROOM); showJoin('Viewer session ended — join again.'); } }
    };
    if (state) paint();
    refresh();
    connectSSE('/api/events?role=viewer&code=' + encodeURIComponent(VIEWER_ROOM) + '&token=' + encodeURIComponent(token), () => refresh());
    every(refresh, 4000);
  };
  if (saved) startViewer(saved, null); else showJoin();
}

/* ---------------- Admin dashboard ---------------- */
const adminToken = () => localStorage.getItem(PORTAL_KEY) || '';
async function adminApi(method, url, body) {
  try { return await api(method, url, body, adminToken()); }
  catch (e) {
    if (e.status === 401) {
      localStorage.removeItem(PORTAL_KEY); localStorage.removeItem(PORTAL_EMAIL_KEY);
      showToast('Admin session expired — please log in again.', 'err');
      renderAdminLogin();
    }
    throw e;
  }
}
function renderAdminLogin() {
  stopAll();
  const email = h('input', { type: 'email', autocomplete: 'username', placeholder: 'admin@example.com' });
  const password = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Your admin password' });
  const err = h('p', { class: 'error', role: 'alert' });
  const btn = h('button', { class: 'btn gold lg full' }, '🔐 Log in to Dashboard');
  const submit = async () => {
    err.textContent = ''; btn.disabled = true; btn.textContent = 'Logging in…';
    try {
      const d = await api('POST', '/api/admin/login', { email: email.value.trim(), password: password.value });
      localStorage.setItem(PORTAL_KEY, d.token);
      localStorage.setItem(PORTAL_EMAIL_KEY, d.email || email.value.trim());
      showToast('Welcome back, admin', 'ok'); sfx.correct();
      location.hash = 'overview';
      route();
    } catch (e) { err.textContent = e.message; }
    btn.disabled = false; btn.textContent = '🔐 Log in to Dashboard';
  };
  btn.addEventListener('click', submit);
  [email, password].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
  mountPortal(h('div', { class: 'wrap narrow' },
    h('div', { class: 'dash-head center' }, h('span', { class: 'eyebrow' }, '🔐 Host Console'),
      h('h1', null, 'Admin Dashboard'),
      h('p', null, 'Log in to manage quizzes, rooms, questions and registrations.')),
    h('div', { class: 'card stack' }, field('Admin email', email), field('Password', password), err, btn,
      h('p', { class: 'muted center', style: 'margin:0;font-size:.86rem' },
        'Credentials come from the server environment (ADMIN_EMAIL / ADMIN_PASSWORD).'))));
  email.focus();
}
async function adminLogout() {
  try { await api('POST', '/api/admin/logout', {}, adminToken()); } catch { /* ignore */ }
  localStorage.removeItem(PORTAL_KEY); localStorage.removeItem(PORTAL_EMAIL_KEY);
  location.hash = '';
  renderAdminLogin();
}
const ADMIN_TABS = [
  ['overview', '📊 Overview'], ['rooms', '🎮 Quiz Rooms'], ['bank', '❓ Question Bank'],
  ['results', '🏆 Results'], ['registrations', '📝 Registrations'], ['settings', '⚙️ Settings'],
];
function adminShell(activeTab, content) {
  const email = localStorage.getItem(PORTAL_EMAIL_KEY) || '';
  const tabs = h('nav', { class: 'admin-tabs', 'aria-label': 'Admin dashboard' },
    ...ADMIN_TABS.map(([key, label]) =>
      h('a', { href: '#' + key, class: 'tab-btn' + (activeTab === key ? ' active' : '') }, label)));
  mountPortal(h('div', { class: 'wrap' },
    h('div', { class: 'row between', style: 'margin-bottom:6px' },
      h('div', null, h('h1', { style: 'font-size:clamp(1.7rem,3.4vw,2.4rem)' }, 'Admin Dashboard'),
        h('p', { class: 'muted', style: 'margin:4px 0 0' }, 'Manage quizzes, rooms, questions and teams' + (email ? ' · ' + email : ''))),
      h('div', { class: 'row' }, soundButton(),
        h('a', { class: 'btn ghost sm', href: '/' }, 'Public Site'),
        h('button', { class: 'btn danger sm', onclick: adminLogout }, 'Log out'))),
    tabs, content));
}

/* reusable MCQ form (question bank + room questions) */
function questionForm(initial, opts) {
  const q = initial || {};
  const options = Array.isArray(q.options) && q.options.length === 4 ? q.options : ['', '', '', ''];
  const qInput = h('textarea', { maxlength: 300, placeholder: 'Type the question…' }); qInput.value = q.q || '';
  const optInputs = options.map((o, i) => {
    const inp = textInput({ maxlength: 300, placeholder: 'Option ' + LETTERS[i] }); inp.value = o || ''; return inp;
  });
  const correct = h('select', null, ...LETTERS.map((L, i) =>
    h('option', { value: i, selected: (q.correctIndex || 0) === i ? true : null }, L + ' is correct')));
  const roundName = textInput({ maxlength: 60, placeholder: 'e.g. Science and Technology' });
  roundName.value = q.roundName || '';
  const difficulty = h('select', null, ...['easy', 'medium', 'hard'].map((d) =>
    h('option', { value: d, selected: (q.difficulty || 'medium') === d ? true : null }, d[0].toUpperCase() + d.slice(1))));
  const tags = textInput({ placeholder: 'comma, separated, tags' });
  tags.value = Array.isArray(q.tags) ? q.tags.join(', ') : '';
  const timer = h('input', { type: 'number', min: 3, max: 300, placeholder: 'Default' });
  if (q.timeOverrideSec) timer.value = q.timeOverrideSec;
  const el = h('div', { class: 'stack' },
    field('Question *', qInput),
    h('div', { class: 'two-col' }, ...optInputs.map((inp, i) => field('Option ' + LETTERS[i] + ' *', inp))),
    h('div', { class: 'two-col' }, field('Correct answer', correct), field('Round / category', roundName)),
    opts && opts.bank
      ? h('div', { class: 'two-col' }, field('Difficulty', difficulty), field('Tags', tags))
      : field('Timer override (seconds, optional)', timer));
  return {
    el,
    values() {
      return {
        q: qInput.value.trim(),
        options: optInputs.map((i) => i.value.trim()),
        correctIndex: Number(correct.value),
        roundName: roundName.value.trim() || 'Admin Questions',
        difficulty: difficulty.value,
        tags: tags.value.split(',').map((t) => t.trim()).filter(Boolean),
        timeOverrideSec: timer.value ? Number(timer.value) : null,
      };
    },
  };
}
function validateQuestion(v) {
  if (v.q.length < 4) return 'Enter a question (at least 4 characters).';
  if (v.options.some((o) => !o)) return 'Fill in all 4 options (A–D).';
  return '';
}

/* ---- Overview ---- */
async function renderAdminOverview() {
  adminShell('overview', loadingView('Loading dashboard…'));
  try {
    const [roomsD, bankD, regsD, eventD] = await Promise.all([
      adminApi('GET', '/api/admin/rooms'),
      adminApi('GET', '/api/admin/question-bank').catch(() => ({ total: 0, questions: [] })),
      adminApi('GET', '/api/admin/registrations').catch(() => ({ registrations: [] })),
      adminApi('GET', '/api/admin/event').catch(() => null),
    ]);
    const rooms = roomsD.rooms || [];
    const pending = (regsD.registrations || []).filter((r) => r.status === 'pending').length;
    const stat = (n, l, href) => h('a', { class: 'dash-stat', href },
      h('strong', null, String(n)), h('span', null, l));
    const content = h('div', { class: 'stack' },
      h('div', { class: 'stat-grid' },
        stat(rooms.length, 'Quiz rooms', '#rooms'),
        stat(rooms.filter((r) => r.status === 'running').length, 'Live now', '#rooms'),
        stat(bankD.total || 0, 'Bank questions', '#bank'),
        stat(pending, 'Pending registrations', '#registrations')),
      eventD ? h('div', { class: 'event-bar' },
        h('div', null, h('strong', null, eventD.unlocked || eventD.forceUnlock ? '🔓 Event is unlocked' : '🔒 Event is locked (countdown)'),
          h('div', { class: 'muted', style: 'font-size:.88rem' }, 'Start: ' + fmtDate(Date.parse(eventD.startAt)))),
        h('a', { class: 'btn ghost sm', href: '#settings' }, 'Event settings')) : null,
      h('div', { class: 'card stack' },
        h('div', { class: 'row between' }, h('h2', null, 'Recent quiz rooms'),
          h('a', { class: 'btn gold sm', href: '#rooms' }, '＋ Create / Manage Rooms')),
        rooms.length ? h('div', { class: 'stack-sm' }, ...rooms.slice(0, 6).map(roomCard))
          : h('p', { class: 'muted', style: 'margin:0' }, 'No rooms yet. Create your first quiz room to get a join code for the teams.')),
      h('div', { class: 'card stack' }, h('h2', null, 'Quick quiz management'),
        h('div', { class: 'row' },
          h('a', { class: 'btn gold', href: '#rooms' }, '🎮 Create quiz room'),
          h('a', { class: 'btn ghost', href: '#bank' }, '❓ Add / edit questions'),
          h('a', { class: 'btn ghost', href: '#results' }, '🏆 Publish results'),
          h('a', { class: 'btn ghost', href: '#registrations' }, '📝 Review registrations' + (pending ? ' (' + pending + ' pending)' : '')),
          h('a', { class: 'btn ghost', href: '#settings' }, '⚙️ Event & database'))));
    adminShell('overview', content);
  } catch (e) { if (adminToken()) adminShell('overview', errorCard(e.message, '#overview')); }
}
function roomCard(r) {
  return h('a', { class: 'room-card', href: '#room/' + r.code },
    h('div', null,
      h('div', { class: 'row' }, h('span', { class: 'codechip' }, r.code), statusPill(r.status),
        h('strong', null, r.name || 'Quiz room')),
      h('div', { class: 'muted', style: 'font-size:.86rem;margin-top:4px' },
        r.totalQuestions + ' questions · ' + r.questionTimeSec + 's each · ' +
        ((r.teams || []).map((t) => t.name).join(' vs ') || 'no teams yet') +
        (r.liveViewers ? ' · 👀 ' + r.liveViewers : '') + ' · ' + fmtDate(r.createdAt))),
    h('span', { class: 'btn ghost sm' }, 'Manage →'));
}

/* ---- Rooms list + create ---- */
async function renderAdminRooms() {
  adminShell('rooms', loadingView('Loading quiz rooms…'));
  let rooms = [];
  try { rooms = (await adminApi('GET', '/api/admin/rooms')).rooms || []; }
  catch (e) { if (adminToken()) adminShell('rooms', errorCard(e.message, '#rooms')); return; }

  const name = textInput({ maxlength: 60, placeholder: 'e.g. 28 Dec Match 1' });
  const team1 = textInput({ maxlength: 30, placeholder: 'Team 1 name' });
  const team2 = textInput({ maxlength: 30, placeholder: 'Team 2 name' });
  const timer = h('input', { type: 'number', min: 3, max: 60, value: siteInfo.defaultQuestionTimeSec || 7 });
  const mode = h('select', null,
    h('option', { value: 'default' }, 'Default questions (' + siteInfo.totalQuestions + ')'),
    h('option', { value: 'rounds' }, 'Selected rounds only'),
    h('option', { value: 'custom' }, 'Custom — I will add questions myself'));
  const roundChecks = siteInfo.rounds.map((r, i) => {
    const cb = h('input', { type: 'checkbox', value: i, checked: true });
    return { cb, el: h('label', { class: 'check-chip' }, cb, (ROUND_ICONS[i] || '📋') + ' ' + r.name + ' (' + r.total + ')') };
  });
  const roundsBox = h('div', { class: 'rounds-checks', style: 'display:none' }, ...roundChecks.map((x) => x.el));
  mode.addEventListener('change', () => { roundsBox.style.display = mode.value === 'rounds' ? 'grid' : 'none'; });
  const viewerAccess = h('select', null,
    h('option', { value: 'public' }, 'Spectators: anyone with room code'),
    h('option', { value: 'code' }, 'Spectators: need viewer code'));
  const err = h('p', { class: 'error', role: 'alert' });
  const create = async () => {
    err.textContent = '';
    try {
      const d = await adminApi('POST', '/api/admin/rooms', {
        name: name.value.trim(), team1Name: team1.value.trim(), team2Name: team2.value.trim(),
        questionTimeSec: Number(timer.value) || 7, mode: mode.value,
        selectedRounds: roundChecks.filter((x) => x.cb.checked).map((x) => Number(x.cb.value)),
        viewerAccess: viewerAccess.value,
      });
      showToast('Quiz room created: ' + d.code, 'ok'); sfx.correct();
      location.hash = 'room/' + d.code;
    } catch (e) { err.textContent = e.message; }
  };
  adminShell('rooms', h('div', { class: 'stack' },
    h('div', { class: 'card stack' }, h('h2', null, '＋ Create a new quiz room'),
      h('p', { class: 'muted', style: 'margin:0' },
        'If you enter both team names, only those exact teams can join and the code works for 1 minute (you can regenerate it). Leave team names blank for an open room.'),
      h('div', { class: 'two-col' }, field('Room name', name), field('Seconds per question', timer)),
      h('div', { class: 'two-col' }, field('Team 1 (optional)', team1), field('Team 2 (optional)', team2)),
      h('div', { class: 'two-col' }, field('Questions', mode), field('Spectator access', viewerAccess)),
      roundsBox, err,
      h('button', { class: 'btn gold lg', onclick: create }, '🎮 Create Quiz Room & Get Code')),
    h('div', { class: 'card stack' },
      h('div', { class: 'row between' }, h('h2', null, 'All quiz rooms (' + rooms.length + ')'),
        h('button', { class: 'btn ghost sm', onclick: () => renderAdminRooms() }, '↻ Refresh')),
      rooms.length ? h('div', { class: 'stack-sm' }, ...rooms.map(roomCard))
        : h('p', { class: 'muted', style: 'margin:0' }, 'No rooms yet — create one above.'))));
}

/* ---- Room detail: live control + quiz management ---- */
async function renderAdminRoom(code) {
  adminShell('rooms', loadingView('Loading room ' + code + '…'));
  let detail = null;
  const liveBox = h('div', { class: 'stack' });
  const manageBox = h('div', { class: 'stack' });
  let editingQ = null; // question object being edited, or null = adding

  const fetchDetail = async () => {
    detail = await adminApi('GET', '/api/admin/rooms/' + code);
    if (detail.serverNow) clockOffset = detail.serverNow - Date.now();
    return detail;
  };
  const act = async (action, body, okMsg) => {
    try {
      const d = await adminApi('POST', '/api/admin/rooms/' + code + '/' + action, body || {});
      if (okMsg) showToast(okMsg, 'ok');
      if (action === 'regenerate-code' && d.code && d.code !== code) { location.hash = 'room/' + d.code; return d; }
      await fetchDetail(); paintLive(); paintManage();
      return d;
    } catch (e) { showToast(e.message, 'err'); }
  };

  function paintLive() {
    if (!detail) return;
    const room = detail.room, teams = detail.teams || [], qs = detail.questions || [];
    const cur = room.status === 'running' ? qs[room.currentIndex] : null;
    const copyBtn = h('button', { class: 'btn ghost sm' }, '📋 Copy code');
    copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(room.code); showToast('Room code copied: ' + room.code, 'ok'); }
      catch { showToast('Room code: ' + room.code); }
    });
    const controls = [];
    if (room.status === 'lobby') {
      controls.push(h('button', { class: 'btn gold lg', disabled: teams.length !== 2 || !qs.length,
        title: teams.length !== 2 ? 'Wait until both teams join' : '' , onclick: () => act('start', {}, 'Quiz started!') },
        '▶ Start Quiz' + (teams.length !== 2 ? ' (waiting for ' + (2 - teams.length) + ' team)' : '')));
      controls.push(h('button', { class: 'btn ghost', onclick: () => act('regenerate-code', {}, 'New 1-minute code generated') }, '↻ Regenerate code'));
    }
    if (room.status === 'running') {
      controls.push(
        h('button', { class: 'btn ghost', disabled: room.currentIndex <= 0, onclick: () => act('prev') }, '⏮ Previous'),
        room.questionPhase === 'active'
          ? h('button', { class: 'btn teal', onclick: () => act('reveal', {}, 'Answer revealed') }, '👁 Reveal answer')
          : null,
        h('button', { class: 'btn ghost', onclick: () => act('restart-timer', { clearAnswers: false }, 'Timer restarted') }, '⏱ Restart timer'),
        h('button', { class: 'btn gold', onclick: () => act('next', {}, room.currentIndex + 1 >= qs.length ? 'Quiz finished' : 'Next question') },
          room.currentIndex + 1 >= qs.length ? '🏁 Finish quiz' : 'Next question ⏭'),
        h('button', { class: 'btn danger', onclick: async () => {
          if (await askConfirm('End quiz now?', 'Scores will be final and teams will see the result.', 'End quiz', true)) act('end', {}, 'Quiz ended');
        } }, '■ End quiz'));
    }
    if (room.status === 'finished') {
      const sorted = [...teams].sort((a, b) => b.score - a.score);
      controls.push(h('p', { class: 'verdict', style: 'margin:0' },
        sorted.length === 2 && sorted[0].score === sorted[1].score ? '🤝 Tie game!' : '🏆 Winner: ' + (sorted[0] ? sorted[0].name : '—')));
    }
    controls.push(
      h('button', { class: 'btn ghost sm', onclick: async () => {
        if (await askConfirm('Archive this room?', 'It will disappear from the rooms list. Scores stay saved.', 'Archive')) {
          await act('archive', {}, 'Room archived'); location.hash = 'rooms';
        }
      } }, '🗄 Archive'),
      h('button', { class: 'btn danger sm', onclick: async () => {
        if (await askConfirm('Delete this room?', 'Room ' + room.code + ' and its scores will be deleted permanently.', 'Delete room', true)) {
          try { await adminApi('DELETE', '/api/admin/rooms/' + code); showToast('Room deleted', 'ok'); location.hash = 'rooms'; }
          catch (e) { showToast(e.message, 'err'); }
        }
      } }, '🗑 Delete room'));

    const expiry = room.codeExpiresAt && room.status === 'lobby'
      ? h('p', { class: 'muted', style: 'margin:6px 0 0' },
          Date.now() + clockOffset > room.codeExpiresAt
            ? '⚠️ Join code expired — regenerate it so teams can join.'
            : '⏳ Teams must join within 1 minute of code creation, with their exact team names.')
      : null;

    liveBox.replaceChildren(
      h('div', { class: 'code-hero' },
        h('div', null, h('span', { class: 'eyebrow' }, 'Room code — share with both teams'),
          h('div', { class: 'code-big' }, room.code), expiry,
          h('div', { class: 'row', style: 'margin-top:10px' }, statusPill(room.status),
            h('span', { class: 'pill' }, qs.length + ' questions'),
            h('span', { class: 'pill' }, room.questionTimeSec + 's each'),
            detail.liveViewers ? h('span', { class: 'pill' }, '👀 ' + detail.liveViewers + ' watching') : null,
            room.name ? h('strong', null, room.name) : null)),
        h('div', { class: 'stack-sm' }, copyBtn,
          h('a', { class: 'btn ghost sm', href: '/watch/' + room.code, target: '_blank', rel: 'noopener' }, '👀 Spectator view'),
          h('a', { class: 'btn ghost sm', href: '#rooms' }, '← All rooms'))),
      h('div', { class: 'admin-control-grid' },
        h('div', { class: 'card stack' },
          h('h2', null, cur ? 'Question ' + cur.number + ' / ' + qs.length + ' · ' + (cur.roundName || '') : 'Live control'),
          cur ? h('div', null, h('h3', { style: 'font-size:1.25rem' }, cur.q),
            h('div', { class: 'admin-opts' }, ...(cur.options || []).map((o, i) =>
              h('div', { class: 'admin-opt' + (i === cur.correctIndex ? ' right' : '') },
                h('b', null, LETTERS[i]), o, i === cur.correctIndex ? ' ✓' : ''))),
            h('p', { class: 'muted', style: 'margin:0' },
              room.questionPhase === 'active' ? '⏱ Timer running — teams are answering…' : 'Answer revealed to teams.'))
            : h('p', { class: 'muted', style: 'margin:0' },
                room.status === 'lobby' ? 'Add/check questions below, wait for both teams to join with the code, then press Start Quiz.'
                : 'Quiz finished. Final scores are on the right.'),
          h('div', { class: 'row' }, ...controls.filter(Boolean))),
        h('div', { class: 'card stack' }, h('h2', null, 'Teams & scores'),
          teams.length ? h('div', { class: 'stack-sm' }, ...teams.map((t, i) =>
            h('div', { class: 'live-team-row t' + (i + 1) },
              h('div', null, h('strong', null, t.name),
                h('div', { class: 'muted', style: 'font-size:.82rem' },
                  t.answered + ' answered' + (cur ? (t.answeredCurrent ? ' · answered current ✓' : ' · thinking…') : ''))),
              h('strong', { style: 'font-size:1.5rem' }, String(t.score)))))
            : h('p', { class: 'muted', style: 'margin:0' },
                'No teams joined yet.' + ((room.expectedTeams || []).length ? ' Expected: ' + room.expectedTeams.join(' vs ') + '.' : '')))),
      resultsTable(detail, act));
    startArenaTimer({ room });
  }

  function resultsTable(d, actFn) {
    const teams = d.teams || [], qs = d.questions || [];
    if (!teams.length || !qs.length || d.room.status === 'lobby') return null;
    const cell = (t, q) => {
      const r = t.results && t.results[q.id];
      if (!r || r.optionIndex == null) return h('span', { class: 'blank' }, '— no answer');
      const mark = h('button', { class: 'mark ' + (r.correct ? 'ok' : 'no'),
        title: 'Click to override this answer as ' + (r.correct ? 'wrong' : 'correct'),
        onclick: () => actFn('override', { teamId: t.id, questionId: q.id, correct: !r.correct }, 'Score updated') },
        r.correct ? '✓ correct' : '✗ wrong');
      return h('div', { class: 'ans' }, h('span', null, LETTERS[r.optionIndex] + '. ' + r.given), mark);
    };
    return h('details', { class: 'round' },
      h('summary', null, h('span', null, '📋 Answer sheet & score override'), h('span', { class: 'muted' }, 'click ✓/✗ to override')),
      h('div', { class: 'tablewrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Question'),
          ...teams.map((t) => h('th', null, t.name + ' (' + t.score + ')')))),
        h('tbody', null, ...qs.map((q) => h('tr', null,
          h('td', null, String(q.number)),
          h('td', null, q.q, h('div', { class: 'right-col' }, '✓ ' + LETTERS[q.correctIndex] + '. ' + (q.options ? q.options[q.correctIndex] : q.answer))),
          ...teams.map((t) => h('td', null, cell(t, q)))))))));
  }

  function paintManage() {
    if (!detail) return;
    const room = detail.room, qs = detail.questions || [];
    const form = questionForm(editingQ, {});
    const err = h('p', { class: 'error', role: 'alert' });
    const saveQ = async () => {
      const v = form.values(); const bad = validateQuestion(v);
      if (bad) { err.textContent = bad; return; }
      try {
        if (editingQ) await adminApi('PUT', '/api/admin/rooms/' + code + '/questions/' + editingQ.id, v);
        else await adminApi('POST', '/api/admin/rooms/' + code + '/questions', v);
        showToast(editingQ ? 'Question updated' : 'Question added to quiz', 'ok');
        editingQ = null; await fetchDetail(); paintLive(); paintManage();
      } catch (e) { err.textContent = e.message; }
    };
    const bankBox = h('div', { class: 'stack-sm' }, h('p', { class: 'muted', style: 'margin:0' }, 'Loading question bank…'));
    adminApi('GET', '/api/admin/question-bank').then((bank) => {
      const items = bank.questions || [];
      if (!items.length) {
        bankBox.replaceChildren(h('p', { class: 'muted', style: 'margin:0' },
          'Question bank is empty. Add questions in the Question Bank tab, then import them here.'));
        return;
      }
      const checks = items.map((q) => {
        const cb = h('input', { type: 'checkbox', value: q.id });
        return { cb, el: h('label', { class: 'check-chip', style: 'align-items:flex-start' }, cb,
          h('span', null, h('strong', null, q.q),
            h('span', { class: 'muted', style: 'display:block;font-size:.82rem' },
              (q.roundName || '') + ' · ✓ ' + LETTERS[q.correctIndex] + '. ' + (q.options ? q.options[q.correctIndex] : '')))) };
      });
      bankBox.replaceChildren(
        h('div', { class: 'stack-sm', style: 'max-height:320px;overflow:auto' }, ...checks.map((x) => x.el)),
        h('button', { class: 'btn teal', disabled: room.status !== 'lobby',
          onclick: async () => {
            const ids = checks.filter((x) => x.cb.checked).map((x) => x.cb.value);
            if (!ids.length) { showToast('Select at least one bank question.', 'err'); return; }
            try {
              const d = await adminApi('POST', '/api/admin/rooms/' + code + '/import-bank', { questionIds: ids });
              showToast('Imported ' + d.imported + ' question(s) into this quiz', 'ok');
              await fetchDetail(); paintLive(); paintManage();
            } catch (e) { showToast(e.message, 'err'); }
          } }, room.status === 'lobby' ? '⬇ Import selected into this quiz' : 'Import available in lobby only'));
    }).catch(() => bankBox.replaceChildren(h('p', { class: 'error' }, 'Could not load question bank.')));

    manageBox.replaceChildren(
      h('div', { class: 'card stack' },
        h('h2', null, editingQ ? '✏️ Edit question #' + editingQ.number : '＋ Add question to this quiz'),
        form.el, err,
        h('div', { class: 'row' },
          h('button', { class: 'btn gold', onclick: saveQ }, editingQ ? 'Save changes' : 'Add question'),
          editingQ ? h('button', { class: 'btn ghost', onclick: () => { editingQ = null; paintManage(); } }, 'Cancel edit') : null)),
      h('div', { class: 'card stack' }, h('h2', null, '⬇ Import from question bank'), bankBox),
      h('div', { class: 'card stack' },
        h('h2', null, 'Quiz questions (' + qs.length + ')'),
        qs.length ? h('div', { class: 'stack-sm' }, ...qs.map((q) =>
          h('div', { class: 'q-list-item' + (room.status === 'running' && room.currentIndex === q.number - 1 ? ' active' : '') },
            h('div', null,
              h('strong', null, q.number + '. ' + q.q),
              h('div', { class: 'muted', style: 'font-size:.86rem;margin-top:3px' },
                (q.roundName || '') + ' · ✓ ' + LETTERS[q.correctIndex] + '. ' + (q.options ? q.options[q.correctIndex] : q.answer) +
                (q.timeOverrideSec ? ' · ⏱ ' + q.timeOverrideSec + 's' : ''))),
            h('div', { class: 'row' },
              room.status === 'running' ? h('button', { class: 'btn ghost sm',
                onclick: () => act('jump', { index: q.number - 1 }, 'Jumped to question ' + q.number) }, '▶ Go') : null,
              h('button', { class: 'btn ghost sm', onclick: () => { editingQ = q; paintManage(); window.scrollTo({ top: 0, behavior: 'smooth' }); } }, '✏️ Edit'),
              h('button', { class: 'btn danger sm', onclick: async () => {
                if (await askConfirm('Delete this question?', q.q, 'Delete', true)) {
                  try {
                    await adminApi('DELETE', '/api/admin/rooms/' + code + '/questions/' + q.id);
                    showToast('Question deleted', 'ok');
                    if (editingQ && editingQ.id === q.id) editingQ = null;
                    await fetchDetail(); paintLive(); paintManage();
                  } catch (e) { showToast(e.message, 'err'); }
                }
              } }, '🗑')))))
          : h('p', { class: 'muted', style: 'margin:0' }, 'No questions in this quiz yet — add one above or import from the bank.')));
  }

  try {
    await fetchDetail();
    adminShell('rooms', h('div', { class: 'stack' }, liveBox, manageBox));
    paintLive(); paintManage();
    const refreshLive = async () => { try { await fetchDetail(); paintLive(); } catch { /* keep last */ } };
    connectSSE('/api/events?role=admin&code=' + encodeURIComponent(code) + '&token=' + encodeURIComponent(adminToken()), () => refreshLive());
    every(refreshLive, 5000);
  } catch (e) { if (adminToken()) adminShell('rooms', errorCard(e.message, '#rooms')); }
}

/* ---- Question bank ---- */
async function renderAdminBank() {
  adminShell('bank', loadingView('Loading question bank…'));
  let items = [];
  try { items = (await adminApi('GET', '/api/admin/question-bank')).questions || []; }
  catch (e) { if (adminToken()) adminShell('bank', errorCard(e.message, '#bank')); return; }
  let editing = null, search = '', diffFilter = '';
  const listBox = h('div', { class: 'stack-sm' });
  const formBox = h('div', { class: 'stack' });

  const paintForm = () => {
    const form = questionForm(editing, { bank: true });
    const err = h('p', { class: 'error', role: 'alert' });
    formBox.replaceChildren(
      h('h2', null, editing ? '✏️ Edit bank question' : '＋ Add question to bank'),
      form.el, err,
      h('div', { class: 'row' },
        h('button', { class: 'btn gold', onclick: async () => {
          const v = form.values(); const bad = validateQuestion(v);
          if (bad) { err.textContent = bad; return; }
          try {
            if (editing) await adminApi('PUT', '/api/admin/question-bank/' + editing.id, v);
            else await adminApi('POST', '/api/admin/question-bank', v);
            showToast(editing ? 'Question updated' : 'Question added to bank', 'ok');
            editing = null; renderAdminBank();
          } catch (e) { err.textContent = e.message; }
        } }, editing ? 'Save changes' : 'Add to bank'),
        editing ? h('button', { class: 'btn ghost', onclick: () => { editing = null; paintForm(); } }, 'Cancel edit') : null));
  };
  const paintList = () => {
    const shown = items.filter((q) =>
      (!diffFilter || q.difficulty === diffFilter) &&
      (!search || (q.q + ' ' + (q.roundName || '')).toLowerCase().includes(search)));
    listBox.replaceChildren(...(shown.length ? shown.map((q) =>
      h('div', { class: 'q-list-item' },
        h('div', null, h('strong', null, q.q),
          h('div', { class: 'muted', style: 'font-size:.86rem;margin-top:3px' },
            (q.roundName || 'Admin Questions') + ' · ' + (q.difficulty || 'medium') +
            ' · ✓ ' + LETTERS[q.correctIndex] + '. ' + (q.options ? q.options[q.correctIndex] : q.answer || '') +
            ((q.tags || []).length ? ' · 🏷 ' + q.tags.join(', ') : ''))),
        h('div', { class: 'row' },
          h('button', { class: 'btn ghost sm', onclick: () => { editing = q; paintForm(); window.scrollTo({ top: 0, behavior: 'smooth' }); } }, '✏️ Edit'),
          h('button', { class: 'btn danger sm', onclick: async () => {
            if (await askConfirm('Delete bank question?', q.q, 'Delete', true)) {
              try { await adminApi('DELETE', '/api/admin/question-bank/' + q.id); showToast('Deleted', 'ok'); renderAdminBank(); }
              catch (e) { showToast(e.message, 'err'); }
            }
          } }, '🗑'))))
      : [h('p', { class: 'muted', style: 'margin:0' },
          items.length ? 'No questions match your search/filter.' : 'Bank is empty — add your first question above, or import JSON below.')]));
  };
  const searchInput = textInput({ placeholder: '🔍 Search questions or rounds…' });
  searchInput.addEventListener('input', () => { search = searchInput.value.trim().toLowerCase(); paintList(); });
  const diffSelect = h('select', null,
    h('option', { value: '' }, 'All difficulties'),
    ...['easy', 'medium', 'hard'].map((d) => h('option', { value: d }, d[0].toUpperCase() + d.slice(1))));
  diffSelect.addEventListener('change', () => { diffFilter = diffSelect.value; paintList(); });

  const importText = h('textarea', { placeholder: 'Paste JSON array, e.g. [{"q":"2+2?","options":["1","2","3","4"],"correctIndex":3,"roundName":"Maths"}]', style: 'min-height:110px;font-family:monospace;font-size:.85rem' });
  const importErr = h('p', { class: 'error', role: 'alert' });
  const exportBtn = h('button', { class: 'btn ghost', onclick: () => {
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'question-bank.json' });
    document.body.append(a); a.click(); a.remove();
  } }, '⬆ Export bank JSON');

  adminShell('bank', h('div', { class: 'stack' },
    h('div', { class: 'card' }, formBox),
    h('div', { class: 'card stack' },
      h('div', { class: 'row between' }, h('h2', null, 'Question bank (' + items.length + ')'), exportBtn),
      h('div', { class: 'toolbar' }, searchInput, diffSelect),
      listBox),
    h('div', { class: 'card stack' }, h('h2', null, '⬇ Bulk import questions (JSON)'),
      h('p', { class: 'muted', style: 'margin:0' }, 'Paste up to 200 questions as a JSON array. Each needs q, 4 options and correctIndex (0–3).'),
      importText, importErr,
      h('button', { class: 'btn teal', onclick: async () => {
        importErr.textContent = '';
        let parsed;
        try { parsed = JSON.parse(importText.value); } catch { importErr.textContent = 'That is not valid JSON.'; return; }
        if (!Array.isArray(parsed)) { importErr.textContent = 'Paste a JSON array of questions.'; return; }
        try {
          const d = await adminApi('POST', '/api/admin/question-bank/import', { questions: parsed });
          showToast('Imported ' + d.imported + ' question(s)' + (d.skipped ? ', skipped ' + d.skipped + ' invalid' : ''), 'ok');
          renderAdminBank();
        } catch (e) { importErr.textContent = e.message; }
      } }, 'Import questions'))));
  paintForm(); paintList();
}

/* ---- Registrations ---- */
async function renderAdminRegistrations() {
  adminShell('registrations', loadingView('Loading registrations…'));
  let regs = [];
  try { regs = (await adminApi('GET', '/api/admin/registrations')).registrations || []; }
  catch (e) { if (adminToken()) adminShell('registrations', errorCard(e.message, '#registrations')); return; }
  let filter = '';
  const listBox = h('div', { class: 'stack-sm' });
  const paint = () => {
    const shown = regs.filter((r) => !filter || r.status === filter);
    listBox.replaceChildren(...(shown.length ? shown.map((r) => {
      const note = textInput({ maxlength: 200, placeholder: 'Admin note (optional)' });
      note.value = r.adminNote || '';
      const setStatus = async (status) => {
        try {
          await adminApi('POST', '/api/admin/registrations/' + r.id + '/status', { status, adminNote: note.value.trim() });
          showToast('Team ' + r.teamName + ' ' + status, 'ok'); renderAdminRegistrations();
        } catch (e) { showToast(e.message, 'err'); }
      };
      return h('div', { class: 'req-card ' + r.status },
        h('div', { style: 'flex:1;min-width:240px' },
          h('div', { class: 'row' }, h('strong', null, r.teamName),
            h('span', { class: 'pill ' + (r.status === 'approved' ? 'finished' : r.status === 'rejected' ? '' : 'running') }, r.status)),
          h('div', { class: 'muted', style: 'font-size:.88rem;margin-top:4px' },
            'Captain: ' + r.captainName + ' · ' + r.contact + (r.note ? ' · “' + r.note + '”' : '') + ' · ' + fmtDate(r.createdAt)),
          h('div', { style: 'margin-top:10px;max-width:420px' }, note)),
        h('div', { class: 'row' },
          r.status !== 'approved' ? h('button', { class: 'btn good sm', onclick: () => setStatus('approved') }, '✅ Approve') : null,
          r.status !== 'rejected' ? h('button', { class: 'btn ghost sm', onclick: () => setStatus('rejected') }, 'Reject') : null,
          r.status !== 'pending' ? h('button', { class: 'btn ghost sm', onclick: () => setStatus('pending') }, 'Back to pending') : null,
          h('button', { class: 'btn danger sm', onclick: async () => {
            if (await askConfirm('Delete registration?', r.teamName, 'Delete', true)) {
              try { await adminApi('DELETE', '/api/admin/registrations/' + r.id); showToast('Deleted', 'ok'); renderAdminRegistrations(); }
              catch (e) { showToast(e.message, 'err'); }
            }
          } }, '🗑')));
    }) : [h('p', { class: 'muted', style: 'margin:0' }, 'No registration requests' + (filter ? ' with status “' + filter + '”' : ' yet') + '. Teams can register from the public site.')]));
  };
  const filterSelect = h('select', null,
    h('option', { value: '' }, 'All statuses'),
    ...['pending', 'approved', 'rejected'].map((s) => h('option', { value: s }, s[0].toUpperCase() + s.slice(1))));
  filterSelect.addEventListener('change', () => { filter = filterSelect.value; paint(); });
  adminShell('registrations', h('div', { class: 'card stack' },
    h('div', { class: 'row between' }, h('h2', null, 'Team registrations (' + regs.length + ')'),
      h('div', { class: 'row' }, filterSelect,
        h('button', { class: 'btn ghost sm', onclick: () => renderAdminRegistrations() }, '↻ Refresh'))),
    listBox));
  paint();
}

/* ---- Results (Quiz / Speech / Naat / ...) ---- */
async function renderAdminResults() {
  adminShell('results', loadingView('Loading results…'));
  let results = [];
  try { results = (await adminApi('GET', '/api/admin/results')).results || []; }
  catch (e) { if (adminToken()) adminShell('results', errorCard(e.message, '#results')); return; }

  let editingId = null;
  let filter = '';
  const CATEGORIES = ['Quiz', 'Speech', 'Naat'];
  const categorySelect = h('select', null,
    ...CATEGORIES.map((c) => h('option', { value: c }, resultCategoryIcon(c) + ' ' + c)),
    h('option', { value: '__other' }, 'Other (custom category)'));
  const customCategory = textInput({ maxlength: 40, placeholder: 'e.g. Tilawat, Debate, Essay' });
  const customWrap = h('div', { style: 'display:none' }, field('Custom category *', customCategory));
  categorySelect.addEventListener('change', () => {
    customWrap.style.display = categorySelect.value === '__other' ? '' : 'none';
  });
  const position = h('input', { type: 'number', min: 1, max: 99, value: 1 });
  const name = textInput({ maxlength: 80, placeholder: 'Winner name / team name' });
  const teamOrInstitution = textInput({ maxlength: 80, placeholder: 'Team / class / institution (optional)' });
  const score = textInput({ maxlength: 40, placeholder: 'e.g. 95/100 (optional)' });
  const remarks = textInput({ maxlength: 200, placeholder: 'Remarks (optional)' });
  const published = h('input', { type: 'checkbox', checked: true });
  const formErr = h('p', { class: 'error', role: 'alert' });
  const formTitle = h('h2', null, '🏆 Add result');
  const submitBtn = h('button', { class: 'btn gold' }, '＋ Add Result');
  const cancelBtn = h('button', { class: 'btn ghost', style: 'display:none' }, 'Cancel edit');

  const resetForm = () => {
    editingId = null;
    categorySelect.value = 'Quiz';
    customCategory.value = '';
    customWrap.style.display = 'none';
    position.value = 1;
    [name, teamOrInstitution, score, remarks].forEach((i) => { i.value = ''; });
    published.checked = true;
    formErr.textContent = '';
    formTitle.textContent = '🏆 Add result';
    submitBtn.textContent = '＋ Add Result';
    cancelBtn.style.display = 'none';
  };
  cancelBtn.addEventListener('click', resetForm);
  submitBtn.addEventListener('click', async () => {
    formErr.textContent = '';
    const category = categorySelect.value === '__other' ? customCategory.value.trim() : categorySelect.value;
    const body = {
      category,
      position: Number(position.value),
      name: name.value.trim(),
      teamOrInstitution: teamOrInstitution.value.trim(),
      score: score.value.trim(),
      remarks: remarks.value.trim(),
      published: published.checked,
    };
    if (!body.category) { formErr.textContent = 'Enter a category (e.g. Quiz, Speech, Naat).'; return; }
    if (!body.name) { formErr.textContent = 'Enter the winner name.'; return; }
    if (!Number.isInteger(body.position) || body.position < 1 || body.position > 99) {
      formErr.textContent = 'Position must be a whole number between 1 and 99.'; return;
    }
    submitBtn.disabled = true;
    try {
      if (editingId) {
        await adminApi('PATCH', '/api/admin/results/' + editingId, body);
        showToast('Result updated', 'ok');
      } else {
        await adminApi('POST', '/api/admin/results', body);
        showToast('Result added (' + body.category + ' · ' + positionLabel(body.position) + ')', 'ok');
      }
      renderAdminResults();
    } catch (e) { formErr.textContent = e.message; submitBtn.disabled = false; }
  });

  const startEdit = (r) => {
    editingId = r.id;
    const known = CATEGORIES.find((c) => c.toLowerCase() === String(r.category || '').trim().toLowerCase());
    if (known) {
      categorySelect.value = known;
      customCategory.value = '';
      customWrap.style.display = 'none';
    } else {
      categorySelect.value = '__other';
      customCategory.value = r.category || '';
      customWrap.style.display = '';
    }
    position.value = r.position || 1;
    name.value = r.name || '';
    teamOrInstitution.value = r.teamOrInstitution || '';
    score.value = r.score || '';
    remarks.value = r.remarks || '';
    published.checked = !!r.published;
    formErr.textContent = '';
    formTitle.textContent = '✏️ Edit result — ' + (r.category || '') + ' ' + positionLabel(r.position);
    submitBtn.textContent = 'Save changes';
    cancelBtn.style.display = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    name.focus();
  };

  const listBox = h('div', { class: 'stack' });
  const paintList = () => {
    const shown = results.filter((r) => !filter ||
      String(r.category || '').trim().toLowerCase() === filter);
    if (!shown.length) {
      listBox.replaceChildren(h('p', { class: 'muted', style: 'margin:0' },
        results.length ? 'No results in this category yet.'
          : 'No results yet. Add the first Quiz, Speech or Naat result above — published results appear on the public Results page.'));
      return;
    }
    listBox.replaceChildren(...groupResults(shown).map((g) =>
      h('div', { class: 'stack-sm' },
        h('h3', { style: 'margin:8px 0 2px' }, resultCategoryIcon(g.category) + ' ' + g.category + ' (' + g.items.length + ')'),
        ...g.items.map((r) => h('div', { class: 'req-card result-admin-row' + (r.published ? '' : ' unpublished') },
          h('div', { style: 'flex:1;min-width:220px' },
            h('div', { class: 'row' },
              h('span', { class: 'position-badge pos-' + (Number(r.position) || 0) }, positionLabel(r.position)),
              h('strong', null, r.name || ''),
              h('span', { class: 'pill ' + (r.published ? 'finished' : 'running') }, r.published ? 'Published' : 'Hidden')),
            h('div', { class: 'muted', style: 'font-size:.88rem;margin-top:4px' },
              [r.teamOrInstitution, r.score ? 'Score: ' + r.score : '', r.remarks].filter(Boolean).join(' · ') || '—')),
          h('div', { class: 'row' },
            h('button', { class: 'btn ghost sm', onclick: () => startEdit(r) }, '✏️ Edit'),
            h('button', { class: 'btn ghost sm', onclick: async () => {
              try {
                await adminApi('PATCH', '/api/admin/results/' + r.id, { published: !r.published });
                showToast(r.published ? 'Result hidden from public page' : 'Result published', 'ok');
                renderAdminResults();
              } catch (e) { showToast(e.message, 'err'); }
            } }, r.published ? '🙈 Unpublish' : '📢 Publish'),
            h('button', { class: 'btn danger sm', onclick: async () => {
              if (await askConfirm('Delete result?', (r.category || '') + ' · ' + positionLabel(r.position) + ' · ' + (r.name || ''), 'Delete', true)) {
                try { await adminApi('DELETE', '/api/admin/results/' + r.id); showToast('Deleted', 'ok'); renderAdminResults(); }
                catch (e) { showToast(e.message, 'err'); }
              }
            } }, '🗑')))))));
  };

  const filterSelect = h('select', null, h('option', { value: '' }, 'All categories'));
  const seenCats = [];
  for (const r of sortResultsClient(results)) {
    const key = String(r.category || '').trim().toLowerCase();
    if (key && !seenCats.includes(key)) {
      seenCats.push(key);
      filterSelect.append(h('option', { value: key }, resultCategoryIcon(r.category) + ' ' + r.category));
    }
  }
  filterSelect.addEventListener('change', () => { filter = filterSelect.value; paintList(); });

  adminShell('results', h('div', { class: 'stack' },
    h('div', { class: 'card stack' }, formTitle,
      h('p', { class: 'muted', style: 'margin:0' },
        'Publish Quiz, Speech, Naat (or any custom category) results. Published results show on the public ',
        h('a', { href: '/', target: '_blank', rel: 'noopener' }, 'Results dashboard'), ' (#results).'),
      h('div', { class: 'two-col' }, field('Category *', categorySelect), field('Position * (1, 2, 3…)', position)),
      customWrap,
      field('Winner name / team *', name),
      h('div', { class: 'two-col' }, field('Team / institution', teamOrInstitution), field('Score', score)),
      field('Remarks', remarks),
      h('label', { class: 'check-chip' }, published, 'Published (visible on public Results page)'),
      formErr,
      h('div', { class: 'row' }, submitBtn, cancelBtn)),
    h('div', { class: 'card stack' },
      h('div', { class: 'row between' }, h('h2', null, 'Results (' + results.length + ')'),
        h('div', { class: 'row' }, filterSelect,
          h('button', { class: 'btn ghost sm', onclick: () => renderAdminResults() }, '↻ Refresh'))),
      listBox)));
  paintList();
}

/* ---- Settings ---- */
async function renderAdminSettings() {
  adminShell('settings', loadingView('Loading settings…'));
  let event = null, db = null;
  try {
    [event, db] = await Promise.all([
      adminApi('GET', '/api/admin/event').catch(() => null),
      adminApi('GET', '/api/admin/supabase/status').catch(() => null),
    ]);
  } catch (e) { if (adminToken()) adminShell('settings', errorCard(e.message, '#settings')); return; }
  const startAt = h('input', { type: 'datetime-local' });
  if (event && event.startAt) {
    const d = new Date(event.startAt);
    if (!Number.isNaN(d.getTime())) {
      const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
      startAt.value = local.toISOString().slice(0, 16);
    }
  }
  const force = h('input', { type: 'checkbox', checked: event && event.forceUnlock ? true : null });
  const err = h('p', { class: 'error', role: 'alert' });
  const dbText = !db ? 'Status unavailable'
    : db.connected ? '✅ Supabase connected' + (db.tables ? ' · tables: ' + Object.entries(db.tables).map(([k, v]) => k + ' ' + (v ? '✓' : '✗')).join(', ') : '')
    : db.configured ? '⚠️ Supabase configured but not connected — using local file storage'
    : 'ℹ️ Supabase not configured — using local file storage (data/state.json)';
  adminShell('settings', h('div', { class: 'stack' },
    h('div', { class: 'card stack' }, h('h2', null, '🎉 Event launch'),
      h('p', { class: 'muted', style: 'margin:0' },
        'Before the start time the public home page shows a countdown. Turn on force-unlock to open the event early.'),
      h('div', { class: 'two-col' }, field('Event start date/time', startAt),
        h('label', { class: 'check-chip', style: 'align-self:end' }, force, 'Force unlock now')),
      err,
      h('button', { class: 'btn gold', onclick: async () => {
        err.textContent = '';
        try {
          const body = { forceUnlock: force.checked };
          if (startAt.value) body.startAt = new Date(startAt.value).toISOString();
          const d = await adminApi('POST', '/api/admin/event', body);
          showToast(d.unlocked || d.forceUnlock ? 'Event unlocked' : 'Event settings saved', 'ok');
          await loadSiteInfo(); renderAdminSettings();
        } catch (e) { err.textContent = e.message; }
      } }, 'Save event settings')),
    h('div', { class: 'card stack' }, h('h2', null, '🗄 Database'),
      h('div', { class: 'db-bar ' + (db && db.connected ? 'connected' : 'pending') }, dbText),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: () => renderAdminSettings() }, '↻ Check status'),
        h('button', { class: 'btn teal', onclick: async () => {
          try { const d = await adminApi('POST', '/api/admin/supabase/sync', {}); showToast('Synced ' + d.syncedRooms + ' room(s) to Supabase', 'ok'); renderAdminSettings(); }
          catch (e) { showToast(e.message, 'err'); }
        } }, '⬆ Sync rooms to Supabase'))),
    h('div', { class: 'card stack' }, h('h2', null, '🔐 Admin access'),
      h('p', { class: 'muted', style: 'margin:0' },
        'This dashboard lives on your secret route (ADMIN_ROUTE). Login uses ADMIN_EMAIL / ADMIN_PASSWORD from the server environment — change them there and redeploy to rotate credentials. Never share the secret route publicly.'),
      h('div', { class: 'row' }, h('button', { class: 'btn danger', onclick: adminLogout }, 'Log out')))));
}

/* ---------------- Router / init ---------------- */
function route() {
  stopAll();
  const hash = (location.hash || '').replace(/^#\/?/, '');
  if (IS_PORTAL) {
    if (!adminToken()) { renderAdminLogin(); return; }
    if (hash.startsWith('room/')) { renderAdminRoom(hash.slice(5).toUpperCase()); return; }
    if (hash === 'rooms') return renderAdminRooms();
    if (hash === 'bank') return renderAdminBank();
    if (hash === 'results') return renderAdminResults();
    if (hash === 'registrations') return renderAdminRegistrations();
    if (hash === 'settings') return renderAdminSettings();
    return renderAdminOverview();
  }
  if (IS_VIEWER) { renderViewer(); return; }
  if (hash === 'join') return renderJoin();
  if (hash === 'watch') return renderWatch();
  if (hash === 'results') return renderResults();
  if (hash === 'register') return renderRegister();
  if (hash === 'team') return renderTeam();
  return renderHome();
}
async function init() {
  await loadSiteInfo();
  window.addEventListener('hashchange', route);
  route();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
