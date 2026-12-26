'use strict';
// QuizArena v2 — Public Player Website + Secret Host Portal + Viewer/Spectator Portal
const app       = document.getElementById('app');
const dlg       = document.getElementById('dlg');
const toastRoot = document.getElementById('toast-root');
const IS_PORTAL  = window.__ADMIN_PORTAL__ === true;
const IS_VIEWER  = window.__VIEWER_PORTAL__ === true;
const PORTAL_PATH   = window.__ADMIN_PATH__ || '';
const VIEWER_ROOM   = window.__VIEWER_ROOM__ || '';
const TEAM_KEY      = 'quiz.team';
const PORTAL_KEY    = 'quiz.portal.token';
const PORTAL_EMAIL_KEY = 'quiz.portal.email';
const VIEWER_KEY    = 'quiz.viewer.token';
const VIEWER_CODE_KEY = 'quiz.viewer.code';
const SOUND_KEY     = 'quiz.sound';
const LETTERS = ['A', 'B', 'C', 'D'];
const ROUND_ICONS = ['🌍', '🔬', '🏛️', '📚', '🏆'];

let siteInfo = {
  title: 'General Knowledge Quiz Competition',
  defaultQuestionTimeSec: 7,
  totalQuestions: 50,
  event: { startAt: '2026-12-28T10:00:00+05:00', forceUnlock: false, unlocked: false, serverNow: Date.now() },
  rounds: [
    { index: 0, name: 'World General Knowledge',              description: 'Geography, capitals, natural wonders, and global facts.',          total: 10 },
    { index: 1, name: 'Science and Technology',               description: 'Physics, chemistry, biology, and modern discoveries.',             total: 10 },
    { index: 2, name: 'Pakistan General Knowledge',           description: 'National heritage, history, geography, and iconic landmarks.',     total: 10 },
    { index: 3, name: 'History and Literature',               description: 'Turning points in world history and timeless literary classics.',  total: 10 },
    { index: 4, name: 'Sports, Organisations and Miscellaneous', description: 'Athletics, global institutions, games, and rapid-fire trivia.',total: 10 },
  ],
};
let infoClockOffset = 0;

// ---------- Countdown ----------
function eventTimeParts(startAt) {
  const target = Date.parse(startAt || '2026-12-28T10:00:00+05:00');
  const diff   = Math.max(0, target - (Date.now() + infoClockOffset));
  const totalSec = Math.floor(diff / 1000);
  return { diff, days: Math.floor(totalSec / 86400), hours: Math.floor((totalSec % 86400) / 3600), mins: Math.floor((totalSec % 3600) / 60), secs: totalSec % 60 };
}
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtSec(ms) { if (!ms) return '—'; return (ms / 1000).toFixed(1) + 's'; }
function fmtDate(ts) { return ts ? new Date(ts).toLocaleString() : '—'; }

// ---------- Sound FX ----------
let audioCtx = null;
function isSoundOn() { return localStorage.getItem(SOUND_KEY) !== 'off'; }
function toggleSound() {
  const next = isSoundOn() ? 'off' : 'on';
  localStorage.setItem(SOUND_KEY, next);
  showToast(next === 'on' ? 'Sound effects enabled' : 'Sound effects muted', 'ok');
  return next === 'on';
}
function tone(freq, dur, type = 'sine', gainVal = 0.08, delay = 0) {
  if (!isSoundOn()) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
    g.gain.setValueAtTime(gainVal, audioCtx.currentTime + delay);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + delay + dur);
    osc.connect(g); g.connect(audioCtx.destination);
    osc.start(audioCtx.currentTime + delay); osc.stop(audioCtx.currentTime + delay + dur);
  } catch { /* ignore */ }
}
const sfx = {
  tick:    () => tone(880, 0.055, 'triangle', 0.05),
  lock:    () => { tone(523, 0.09, 'sine', 0.08, 0); tone(659, 0.12, 'sine', 0.07, 0.06); },
  correct: () => { tone(523, 0.14, 'triangle', 0.09, 0); tone(659, 0.14, 'triangle', 0.09, 0.09); tone(784, 0.28, 'triangle', 0.1, 0.18); },
  wrong:   () => { tone(240, 0.2, 'sawtooth', 0.05, 0); tone(185, 0.28, 'sawtooth', 0.045, 0.14); },
  win:     () => { [523,659,784,1046].forEach((f, i) => tone(f, 0.26, 'triangle', 0.09, i * 0.11)); },
};

// ---------- DOM helpers ----------
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}
function svgEl(tag, attrs, ...kids) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (v != null) e.setAttribute(k, String(v)); }
  kids.forEach((k) => { if (k) e.append(k); });
  return e;
}
function showToast(message, kind = '') {
  if (!toastRoot) return;
  const el = h('div', { class: 'toast ' + kind }, message);
  toastRoot.append(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .2s'; setTimeout(() => el.remove(), 220); }, 2800);
}
async function api(method, url, body, token) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) { const err = new Error(data.error || 'Request failed'); err.status = r.status; throw err; }
  return data;
}
const cleanups = [];
function every(fn, ms)  { const id = setInterval(fn, ms); cleanups.push(() => clearInterval(id)); return id; }
function listenKey(fn) { document.addEventListener('keydown', fn); cleanups.push(() => document.removeEventListener('keydown', fn)); }
function connectSSE(url, onMsg) {
  const es = new EventSource(url);
  es.onmessage = onMsg;
  cleanups.push(() => es.close());
  return es;
}
function stopAll() { cleanups.splice(0).forEach((f) => { try { f(); } catch {} }); }

// ---------- Dialog helpers ----------
function askConfirm(title, msg, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    if (!dlg) return resolve(false);
    dlg.replaceChildren(
      h('div', { class: 'dlg-body' },
        h('h3', null, title),
        h('p', null, msg),
        h('div', { class: 'dlg-row' },
          h('button', { class: 'btn ghost', onclick: () => { dlg.close(); resolve(false); } }, 'Cancel'),
          h('button', { class: 'btn ' + (danger ? 'danger' : 'gold'), onclick: () => { dlg.close(); resolve(true); } }, okLabel))));
    dlg.showModal();
  });
}
function showAlert(title, msg) {
  return new Promise((resolve) => {
    if (!dlg) return resolve();
    dlg.replaceChildren(
      h('div', { class: 'dlg-body' },
        h('h3', null, title),
        h('p', null, msg),
        h('div', { class: 'dlg-row' },
          h('button', { class: 'btn gold', onclick: () => { dlg.close(); resolve(); } }, 'OK'))));
    dlg.showModal();
  });
}

// ---------- SVG ring timer ----------
function makeRingTimer(totalSec) {
  const R = 36, C = 2 * Math.PI * R;
  const circle = svgEl('circle', { cx: 44, cy: 44, r: R, fill: 'none', stroke: 'var(--gold)', 'stroke-width': 6, 'stroke-dasharray': C, 'stroke-dashoffset': 0, 'stroke-linecap': 'round', style: 'transform:rotate(-90deg);transform-origin:44px 44px;transition:stroke-dashoffset .1s linear,stroke .2s' });
  const label  = svgEl('text', { x: 44, y: 50, 'text-anchor': 'middle', fill: '#fff', 'font-size': 18, 'font-weight': 700, 'font-family': 'var(--display)' }, String(totalSec));
  const svg    = svgEl('svg', { width: 88, height: 88, 'aria-hidden': 'true' }, circle, label);
  const root   = h('div', { class: 'ring-timer' }, svg);
  const strip  = h('div', { class: 'timer-strip' }, h('i'));
  function update(leftMs, limitMs, locked) {
    const frac   = locked ? 0 : Math.max(0, Math.min(1, leftMs / limitMs));
    const sec    = Math.ceil(leftMs / 1000);
    const offset = C * (1 - frac);
    circle.style.strokeDashoffset = offset;
    label.textContent = locked ? '✓' : (sec > 0 ? String(sec) : '0');
    const color = locked ? 'var(--good)' : frac > 0.5 ? 'var(--gold)' : frac > 0.25 ? '#f97316' : 'var(--bad)';
    circle.style.stroke = color;
    root.className = 'ring-timer' + (locked ? ' locked' : frac <= 0.25 ? ' urgent' : frac <= 0.5 ? ' warn' : '');
    strip.firstElementChild.style.width = (frac * 100) + '%';
    strip.firstElementChild.style.background = color;
    return sec;
  }
  return { root, strip, update };
}

// ---------- Sound toggle button ----------
function soundButton() {
  const btn = h('button', { class: 'btn ghost sm icon-btn', title: 'Toggle sound', onclick: () => {
    const on = toggleSound();
    btn.textContent = on ? '🔊' : '🔇';
  }}, isSoundOn() ? '🔊' : '🔇');
  return btn;
}

// =====================================================================
// SHELL LAYOUTS
// =====================================================================
function publicHeader(active, rightExtra) {
  return h('header', { class: 'site-header' },
    h('div', { class: 'header-inner' },
      h('a', { class: 'brand', href: '#home' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
        h('span', null, 'Quiz', h('em', null, 'Arena'))),
      h('nav', { class: 'site-nav' },
        h('ul', null,
          h('li', null, h('a', { href: '#home',      class: active === 'home' ? 'active' : '' }, 'Home')),
          h('li', null, h('a', { href: '#home',      class: '', onclick: (e) => { e.preventDefault(); scrollToSection('rounds'); } }, 'Quiz Rounds')),
          h('li', null, h('a', { href: '#join',      class: active === 'join' ? 'active' : '' }, 'Join Dashboard')))),
      rightExtra || h('div', { class: 'header-actions' }, soundButton())));
}
function publicFooter() {
  return h('footer', { class: 'site-footer' },
    h('div', { class: 'footer-inner' },
      h('div', { class: 'footer-cols' },
        h('div', { class: 'footer-col' },
          h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, '⚡'), h('span', null, 'Quiz', h('em', null, 'Arena'))),
          h('p', { class: 'muted', style: 'font-size:.88rem;margin:8px 0 0' }, 'Real-time two-team MCQ competitions.')),
        h('div', { class: 'footer-col' },
          h('h4', null, 'Navigation'),
          h('ul', null,
            h('li', null, h('a', { href: '#home' }, 'Home')),
            h('li', null, h('a', { href: '#home', onclick: (e) => { e.preventDefault(); scrollToSection('rounds'); } }, 'Quiz Rounds')),
            h('li', null, h('a', { href: '#join' }, 'Join Dashboard')))),
        h('div', { class: 'footer-col' },
          h('h4', null, 'Format'),
          h('ul', null,
            h('li', null, `${siteInfo.rounds.length} Knowledge Rounds`),
            h('li', null, `${siteInfo.defaultQuestionTimeSec}-Second Countdown`),
            h('li', null, '4 Options (A–D) MCQ'),
            h('li', null, 'Live Real-Time Sync')))),
      h('div', { class: 'footer-bottom' },
        h('span', null, `© ${new Date().getFullYear()} QuizArena. All rights reserved.`),
        h('span', null, 'Built for fast, fair, head-to-head competitions'))));
}
function mountPublic(activeNav, content, rightExtra, opts = {}) {
  app.replaceChildren(publicHeader(activeNav, rightExtra), h('main', { class: 'main' }, content), opts.hideFooter ? null : publicFooter());
}
function mountPortal(content, rightExtra) {
  const header = h('header', { class: 'site-header' },
    h('div', { class: 'header-inner' },
      h('a', { class: 'brand', href: PORTAL_PATH },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
        h('span', null, 'Quiz', h('em', null, 'Arena'), ' ', h('span', { class: 'pill custom', style: 'font-size:.66rem;vertical-align:middle;margin-left:6px' }, 'Console'))),
      rightExtra || h('div', { class: 'header-actions' }, soundButton(), h('a', { class: 'btn ghost sm', href: '/' }, 'Public Site'))));
  app.replaceChildren(header, h('main', { class: 'main' }, content));
}
function mountViewer(content) {
  const header = h('header', { class: 'site-header' },
    h('div', { class: 'header-inner' },
      h('a', { class: 'brand', href: '/' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
        h('span', null, 'Quiz', h('em', null, 'Arena'), ' ', h('span', { class: 'pill lobby', style: 'font-size:.66rem;vertical-align:middle;margin-left:6px' }, 'Spectator'))),
      h('div', { class: 'header-actions' }, soundButton())));
  app.replaceChildren(header, h('main', { class: 'main' }, content));
}
function scrollToSection(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth' });
  else location.hash = 'home';
}

// =====================================================================
// MAIN APPLICATION INITIALIZATION
// =====================================================================

// Load site info from API
async function loadSiteInfo() {
  try {
    const data = await api('GET', '/api/info');
    if (data.title) siteInfo.title = data.title;
    if (data.defaultQuestionTimeSec) siteInfo.defaultQuestionTimeSec = data.defaultQuestionTimeSec;
    if (data.totalQuestions) siteInfo.totalQuestions = data.totalQuestions;
    if (data.event) {
      siteInfo.event = data.event;
      infoClockOffset = data.event.serverNow - Date.now();
    }
    if (data.rounds && Array.isArray(data.rounds)) siteInfo.rounds = data.rounds;
  } catch (err) {
    console.warn('Could not load site info:', err.message);
  }
}

// Render public home page
function renderHome() {
  const ev = siteInfo.event;
  const time = eventTimeParts(ev.startAt);
  
  let heroContent;
  if (ev.unlocked || ev.forceUnlock) {
    heroContent = h('div', { class: 'hero' },
      h('h1', null, siteInfo.title),
      h('p', { class: 'lead' }, 'Live two‑team quiz competition with real‑time scoreboards, countdown timers, and head‑to‑head battles.'),
      h('div', { class: 'hero-actions' },
        h('a', { class: 'btn gold lg', href: '#join' }, 'Join Dashboard'),
        h('a', { class: 'btn ghost lg', href: '#home', onclick: (e) => { e.preventDefault(); scrollToSection('rounds'); } }, 'Explore Rounds')));
  } else {
    heroContent = h('div', { class: 'hero locked' },
      h('h1', null, 'QuizArena Launch'),
      h('p', { class: 'lead' }, 'A fast‑paced general‑knowledge competition is coming soon.'),
      h('div', { class: 'countdown' },
        h('div', { class: 'time-unit' }, h('span', { class: 'num' }, pad2(time.days)), h('span', null, 'Days')),
        h('div', { class: 'time-unit' }, h('span', { class: 'num' }, pad2(time.hours)), h('span', null, 'Hours')),
        h('div', { class: 'time-unit' }, h('span', { class: 'num' }, pad2(time.mins)), h('span', null, 'Minutes')),
        h('div', { class: 'time-unit' }, h('span', { class: 'num' }, pad2(time.secs)), h('span', null, 'Seconds'))),
      h('p', { class: 'muted small' }, 'Launching ', h('strong', null, new Date(ev.startAt).toLocaleString())));
  }
  
  const roundsSection = h('section', { id: 'rounds', class: 'section rounds' },
    h('div', { class: 'section-header' },
      h('h2', null, 'Quiz Rounds'),
      h('p', { class: 'section-sub' }, `${siteInfo.rounds.length} rounds, ${siteInfo.totalQuestions} questions, ${siteInfo.defaultQuestionTimeSec}‑second countdown`)),
    h('div', { class: 'rounds-grid' },
      ...siteInfo.rounds.map((r) =>
        h('div', { class: 'round-card' },
          h('div', { class: 'round-icon' }, ROUND_ICONS[r.index] || '📋'),
          h('h3', null, r.name),
          h('p', null, r.description),
          h('div', { class: 'round-meta' },
            h('span', { class: 'pill' }, `${r.total} questions`),
            h('span', { class: 'pill accent' }, `Round ${r.index + 1}`))))));
  
  mountPublic('home', h('div', null, heroContent, roundsSection));
}

// Render join dashboard
function renderJoin() {
  const content = h('div', { class: 'join-dashboard' },
    h('div', { class: 'dashboard-header' },
      h('h2', null, 'Join Dashboard'),
      h('p', null, 'Enter a room code to join a live quiz or watch as a spectator.')),
    h('div', { class: 'join-form' },
      h('input', { 
        type: 'text', 
        id: 'room-code', 
        placeholder: 'Enter room code (e.g., ABC123)', 
        maxlength: 6,
        autocomplete: 'off',
        onkeydown: (e) => { if (e.key === 'Enter') joinRoom(); }
      }),
      h('button', { class: 'btn gold', onclick: joinRoom }, 'Join Room'),
      h('button', { class: 'btn ghost', onclick: () => showAlert('Spectator Mode', 'Enter a room code and click "Join as Viewer" from the room page to watch without participating.') }, 'Join as Viewer')));
  
  mountPublic('join', content);
}

function joinRoom() {
  const codeInput = document.getElementById('room-code');
  const code = (codeInput?.value || '').trim().toUpperCase();
  if (!code || code.length < 3) {
    showAlert('Invalid Code', 'Please enter a valid room code (at least 3 characters).');
    return;
  }
  window.location.href = `/${code}`;
}

// Handle hash routing
function handleHashChange() {
  const hash = window.location.hash.slice(1) || 'home';
  stopAll();
  
  if (IS_PORTAL) {
    // Admin portal logic would go here
    mountPortal(h('div', { class: 'portal-message' },
      h('h2', null, 'Admin Console'),
      h('p', null, 'Please log in to access the admin dashboard.')));
  } else if (IS_VIEWER) {
    // Viewer portal logic would go here
    mountViewer(h('div', { class: 'viewer-message' },
      h('h2', null, 'Spectator View'),
      h('p', null, `Watching room: ${VIEWER_ROOM}`)));
  } else {
    // Public site routing
    if (hash === 'home' || hash === '') {
      renderHome();
    } else if (hash === 'join') {
      renderJoin();
    } else {
      // Assume it's a room code
      window.location.href = `/${hash}`;
    }
  }
}

// Initialize the application
async function init() {
  try {
    await loadSiteInfo();
    
    // Check if we're on an admin or viewer page
    if (IS_PORTAL || IS_VIEWER) {
      // Special portal pages will handle their own routing
      handleHashChange();
    } else {
      // Public site - set up hash navigation
      window.addEventListener('hashchange', handleHashChange);
      handleHashChange();
    }
    
    // Initialize Lucide icons
    if (window.lucide) {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.error('Failed to initialize app:', err);
    app.innerHTML = `
      <div class="error-state">
        <h2>Application Error</h2>
        <p>Failed to load the quiz application. Please refresh the page.</p>
        <button class="btn gold" onclick="window.location.reload()">Reload</button>
      </div>`;
  }
}

// Start the application when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
