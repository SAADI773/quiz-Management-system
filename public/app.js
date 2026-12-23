'use strict';
// QuizArena front end — Landing Page, Header/Footer, Join Dashboard,
// Live 7-Second 4-Option MCQ Arena, and Admin Question Controller.
const app = document.getElementById('app');
const dlg = document.getElementById('dlg');
const TEAM_KEY = 'quiz.team';
const ADMIN_KEY = 'quiz.admin';
const LETTERS = ['A', 'B', 'C', 'D'];
const ROUND_ICONS = ['🌍', '🔬', '🏛️', '📚', '🏆'];

let siteInfo = {
  title: 'General Knowledge Quiz Competition',
  defaultQuestionTimeSec: 7,
  totalQuestions: 50,
  rounds: [
    { index: 0, name: 'World General Knowledge', description: 'Geography, capitals, natural wonders, and global facts.', total: 10 },
    { index: 1, name: 'Science and Technology', description: 'Physics, chemistry, biology, and modern discoveries.', total: 10 },
    { index: 2, name: 'Pakistan General Knowledge', description: 'National heritage, history, geography, and iconic landmarks.', total: 10 },
    { index: 3, name: 'History and Literature', description: 'Turning points in world history and timeless literary classics.', total: 10 },
    { index: 4, name: 'Sports, Organisations and Miscellaneous', description: 'Athletics, global institutions, games, and rapid-fire trivia.', total: 10 },
  ],
};

// ---------- helpers ----------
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
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v != null) e.setAttribute(k, String(v));
  }
  kids.forEach((k) => { if (k) e.append(k); });
  return e;
}

async function api(method, url, body, token) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) {
    const err = new Error(data.error || 'Request failed');
    err.status = r.status;
    throw err;
  }
  return data;
}

const cleanups = [];
function every(fn, ms) {
  const id = setInterval(fn, ms);
  cleanups.push(() => clearInterval(id));
  return id;
}
function listenKey(fn) {
  window.addEventListener('keydown', fn);
  cleanups.push(() => window.removeEventListener('keydown', fn));
}
function connectSSE(url, onMsg) {
  if (typeof EventSource === 'undefined') return null;
  const es = new EventSource(url);
  es.onmessage = (ev) => {
    try { onMsg(JSON.parse(ev.data)); } catch { onMsg({ type: 'update' }); }
  };
  cleanups.push(() => es.close());
  return es;
}
function stopAll() {
  cleanups.splice(0).forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

function mountShell(activeNav, mainContent, extraHeaderRight, options = {}) {
  const header = siteHeader(activeNav, extraHeaderRight);
  const footer = options.hideFooter ? null : siteFooter();
  app.replaceChildren(header, h('main', { class: 'main' }, mainContent), footer);
}

function askConfirm(title, message, okLabel, danger) {
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); resolve(v); };
    dlg.replaceChildren(
      h('h2', null, title),
      h('p', null, message),
      h('div', { class: 'row' },
        h('button', { class: 'btn' + (danger ? ' danger' : ' gold'), onclick: () => done(true) }, okLabel),
        h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Cancel'))
    );
    dlg.onclose = () => resolve(false);
    dlg.showModal();
  });
}

function showAlert(title, message) {
  return new Promise((resolve) => {
    dlg.replaceChildren(
      h('h2', null, title),
      h('p', null, message),
      h('div', { class: 'row' }, h('button', { class: 'btn gold', onclick: () => { dlg.close(); resolve(); } }, 'OK'))
    );
    dlg.onclose = () => resolve();
    dlg.showModal();
  });
}

function fmtSec(ms) {
  if (ms == null) return '—';
  return (ms / 1000).toFixed(1) + 's';
}

function scrollToId(id) {
  if (location.hash !== '' && location.hash !== '#home') {
    location.hash = 'home';
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }), 80);
  } else {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  }
}

function makeRingTimer(totalSec) {
  const r = 34;
  const circ = 2 * Math.PI * r;
  const prog = svgEl('circle', { class: 'prog', cx: 41, cy: 41, r, 'stroke-dasharray': circ, 'stroke-dashoffset': 0 });
  const track = svgEl('circle', { class: 'track', cx: 41, cy: 41, r });
  const val = h('div', { class: 'val' }, String(totalSec));
  const root = h('div', { class: 'ring-timer' }, svgEl('svg', { viewBox: '0 0 82 82' }, track, prog), val);

  const stripFill = h('i', { style: 'width:100%' });
  const strip = h('div', { class: 'timer-strip' }, stripFill);

  function update(leftMs, limitMs, locked) {
    if (locked) {
      val.textContent = '0';
      prog.setAttribute('stroke-dashoffset', String(circ));
      stripFill.style.width = '0%';
      root.className = 'ring-timer';
      strip.className = 'timer-strip';
      return;
    }
    const clamped = Math.max(0, leftMs);
    const ratio = Math.min(1, clamped / Math.max(1, limitMs));
    const sec = Math.ceil(clamped / 1000);
    val.textContent = String(sec);
    prog.setAttribute('stroke-dashoffset', String(circ * (1 - ratio)));
    stripFill.style.width = (ratio * 100).toFixed(1) + '%';
    const cls = ratio <= 0.3 ? ' urgent' : ratio <= 0.58 ? ' warn' : '';
    root.className = 'ring-timer' + cls;
    strip.className = 'timer-strip' + cls;
  }

  return { root, strip, update };
}

// ---------- Header & Footer ----------
function siteHeader(active, rightExtra) {
  const hasTeam = !!localStorage.getItem(TEAM_KEY);
  const nav = h('nav', { class: 'nav-links', 'aria-label': 'Primary' },
    h('a', { class: 'nav-link' + (active === 'home' ? ' active' : ''), href: '#home' }, 'Home'),
    h('button', { class: 'nav-link', type: 'button', onclick: () => scrollToId('how-it-works') }, 'How it works'),
    h('button', { class: 'nav-link', type: 'button', onclick: () => scrollToId('rounds') }, 'Rounds'),
    h('a', { class: 'nav-link' + (active === 'join' || active === 'play' ? ' active' : ''), href: hasTeam ? '#play' : '#join' }, hasTeam ? 'My Quiz' : 'Join Dashboard'),
    h('a', { class: 'nav-link' + (active === 'admin' ? ' active' : ''), href: '#admin' }, 'Admin')
  );
  const actions = rightExtra || h('div', { class: 'header-actions' },
    h('a', { class: 'btn ghost sm', href: '#admin' }, 'Host Quiz'),
    h('a', { class: 'btn gold sm', href: hasTeam ? '#play' : '#join' }, hasTeam ? 'Return to Quiz' : 'Join Now'));

  return h('header', { class: 'site-header' },
    h('div', { class: 'header-inner' },
      h('a', { class: 'brand', href: '#home' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
        h('span', null, 'Quiz', h('em', null, 'Arena'))),
      nav,
      actions));
}

function siteFooter() {
  return h('footer', { class: 'site-footer' },
    h('div', { class: 'container' },
      h('div', { class: 'footer-grid' },
        h('div', { class: 'footer-col' },
          h('a', { class: 'brand', href: '#home' },
            h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '⚡'),
            h('span', null, 'Quiz', h('em', null, 'Arena'))),
          h('p', { class: 'footer-desc' }, 'A fast-paced, live two-team quiz competition platform with admin-controlled questions, 7-second countdown timers, and 4-option multiple choice rounds.')),
        h('div', { class: 'footer-col' },
          h('h4', null, 'Navigate'),
          h('ul', null,
            h('li', null, h('a', { href: '#home' }, 'Home')),
            h('li', null, h('a', { href: '#join' }, 'Join Dashboard')),
            h('li', null, h('a', { href: '#play' }, 'Live Arena')),
            h('li', null, h('a', { href: '#admin' }, 'Admin Panel')))),
        h('div', { class: 'footer-col' },
          h('h4', null, 'Quiz Format'),
          h('ul', null,
            h('li', null, h('a', { href: '#home', onclick: (e) => { e.preventDefault(); scrollToId('rounds'); } }, `${siteInfo.rounds.length} Curated Rounds`)),
            h('li', null, h('a', { href: '#home', onclick: (e) => { e.preventDefault(); scrollToId('how-it-works'); } }, `${siteInfo.defaultQuestionTimeSec}s Per Question`)),
            h('li', null, h('a', { href: '#home', onclick: (e) => { e.preventDefault(); scrollToId('how-it-works'); } }, '4 Options (A–D) MCQ')),
            h('li', null, h('a', { href: '#admin' }, 'Custom Admin Questions')))),
        h('div', { class: 'footer-col' },
          h('h4', null, 'Live Features'),
          h('ul', null,
            h('li', null, h('a', { href: '#join' }, '6-Digit Room Passcode')),
            h('li', null, h('a', { href: '#admin' }, 'Real-Time Sync (SSE)')),
            h('li', null, h('a', { href: '#admin' }, 'Live Scoreboard')),
            h('li', null, h('a', { href: '#admin' }, 'Instant Mark Override'))))),
      h('div', { class: 'footer-bottom' },
        h('span', null, `© ${new Date().getFullYear()} QuizArena · Quiz Management System`),
        h('span', null, 'Built for fast, fair, head-to-head competitions'))));
}

// ---------- Bootstrap & Router ----------
api('GET', '/api/info').then((info) => {
  if (info && Array.isArray(info.rounds)) siteInfo = info;
  if (!location.hash || location.hash === '#home') landingView();
}).catch(() => {});

window.addEventListener('hashchange', route);
route();

function route() {
  stopAll();
  const hash = location.hash.slice(1);
  if (hash === '' || hash === 'home') return landingView();
  if (hash === 'join' || hash === 'dashboard') {
    if (localStorage.getItem(TEAM_KEY)) { location.hash = 'play'; return; }
    return joinDashboardView();
  }
  if (hash === 'play') return teamRoute();
  if (hash === 'admin' || hash.startsWith('admin/')) return adminRoute(hash.split('/'));
  return landingView();
}

// =====================================================================
// LANDING PAGE
// =====================================================================
function landingView() {
  let demoSec = siteInfo.defaultQuestionTimeSec || 7;
  const demoTimer = h('span', { class: 'pill running' }, `⏱ ${demoSec}s left`);
  every(() => {
    demoSec = demoSec <= 1 ? (siteInfo.defaultQuestionTimeSec || 7) : demoSec - 1;
    demoTimer.textContent = `⏱ ${demoSec}s left`;
  }, 1000);

  const hero = h('section', { class: 'landing-hero' },
    h('div', { class: 'container hero-grid' },
      h('div', { class: 'hero-copy' },
        h('span', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), 'Live 2-Team Competition Arena'),
        h('h1', null, 'Fast minds. ', h('span', { class: 'grad-text' }, '7 seconds.'), ' Four choices.'),
        h('p', { class: 'lead' }, 'Host electrifying head-to-head quiz battles with a 6-character passcode, admin-controlled live questions, instant countdown timers, and a real-time scoreboard.'),
        h('div', { class: 'hero-cta' },
          h('a', { class: 'btn gold lg', href: '#join' }, 'Enter Passcode & Play →'),
          h('a', { class: 'btn ghost lg', href: '#admin' }, 'Admin Control Panel')),
        h('div', { class: 'hero-meta' },
          h('span', null, '✓ Real-time synced'),
          h('span', null, '✓ Custom admin questions'),
          h('span', null, '✓ Instant auto-marking'))),
      h('div', { class: 'preview-card', 'aria-label': 'Sample live question preview' },
        h('div', { class: 'preview-top' },
          h('span', { class: 'pill running' }, 'Q12 · Live Preview'),
          demoTimer),
        h('div', { class: 'preview-teams', style: 'margin-bottom:12px;justify-content:space-between' },
          h('span', { class: 'mini-score t1' }, '● Falcons  9'),
          h('span', { class: 'mini-score t2' }, '● Titans  8')),
        h('div', { class: 'preview-timer-bar' }, h('i')),
        h('div', { class: 'preview-q' }, 'Which planet has the most prominent ring system?'),
        h('div', { class: 'preview-opts' },
          h('div', { class: 'preview-opt a' }, h('b', null, 'A'), 'Jupiter'),
          h('div', { class: 'preview-opt b' }, h('b', null, 'B'), 'Uranus'),
          h('div', { class: 'preview-opt c picked' }, h('b', null, 'C'), 'Saturn'),
          h('div', { class: 'preview-opt d' }, h('b', null, 'D'), 'Neptune')),
        h('div', { class: 'preview-foot' },
          h('span', null, 'Keys 1–4 or A–D supported'),
          h('span', { class: 'success-text' }, '● Admin paced')))));

  const stats = h('div', { class: 'container' },
    h('div', { class: 'stats-strip' },
      h('div', { class: 'stat-box' }, h('strong', null, String(siteInfo.totalQuestions)), h('span', null, 'MCQ Questions Ready')),
      h('div', { class: 'stat-box' }, h('strong', null, `${siteInfo.defaultQuestionTimeSec}s`), h('span', null, 'Timer Per Question')),
      h('div', { class: 'stat-box' }, h('strong', null, '4'), h('span', null, 'Options (A–D) Each')),
      h('div', { class: 'stat-box' }, h('strong', null, '2'), h('span', null, 'Competing Teams'))));

  const howItWorks = h('section', { class: 'section', id: 'how-it-works' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' },
        h('span', { class: 'eyebrow' }, 'Simple Flow'),
        h('h2', null, 'From passcode to winner in 4 steps'),
        h('p', null, 'Every question is launched directly by the quiz admin, keeping both teams perfectly synchronized with zero lag.')),
      h('div', { class: 'steps-grid' },
        stepCard('1', 'Admin Creates Room', 'Sign in to the Admin Panel, customize questions or pick rounds, set the 7-second timer, and generate a 6-character passcode.'),
        stepCard('2', 'Teams Join Dashboard', 'Both teams open the Join Dashboard, enter the passcode and their unique team name, and enter the live waiting lobby.'),
        stepCard('3', 'Admin Pushes Questions', 'Press Start to launch each 4-option MCQ simultaneously. Teams have 7 seconds to lock in their choice before time runs out.'),
        stepCard('4', 'Live Scores & Verdict', 'Answers auto-grade immediately with response-time tracking. Admin can override any mark and crown the champion.'))));

  const rounds = h('section', { class: 'section', id: 'rounds' },
    h('div', { class: 'container' },
      h('div', { class: 'section-head' },
        h('span', { class: 'eyebrow' }, 'Question Bank'),
        h('h2', null, `${siteInfo.rounds.length} exciting rounds — plus custom questions`),
        h('p', null, 'Run the full 50-question bank, select specific rounds, or add your own custom 4-option MCQ questions right in the Admin Dashboard.')),
      h('div', { class: 'rounds-grid' },
        siteInfo.rounds.map((r, i) => h('div', { class: 'round-card' },
          h('div', { class: 'round-icon', 'aria-hidden': 'true' }, ROUND_ICONS[i % ROUND_ICONS.length]),
          h('h3', null, r.name),
          h('p', null, r.description || 'Rapid-fire multiple choice questions.'),
          h('span', { class: 'round-count' }, `${r.total} MCQ Questions`))))));

  const cta = h('div', { class: 'container' },
    h('div', { class: 'cta-banner' },
      h('h2', null, 'Ready to take the stage?'),
      h('p', null, 'Have a passcode from your host? Jump straight into the Join Dashboard — or open the Admin Panel to create a fresh competition room.'),
      h('div', { class: 'row', style: 'justify-content:center' },
        h('a', { class: 'btn gold lg', href: '#join' }, 'Open Join Dashboard'),
        h('a', { class: 'btn teal lg', href: '#admin' }, 'Create a Quiz Room'))));

  mountShell('home', [hero, stats, howItWorks, rounds, cta]);
  window.scrollTo(0, 0);
}

function stepCard(num, title, text) {
  return h('div', { class: 'step-card' },
    h('div', { class: 'step-num' }, num),
    h('h3', null, title),
    h('p', null, text));
}

// =====================================================================
// TEAM JOIN DASHBOARD
// =====================================================================
function joinDashboardView() {
  const err = h('p', { class: 'error', role: 'alert' });
  const code = h('input', {
    id: 'code', class: 'code-input', type: 'text', maxlength: '6',
    autocomplete: 'off', placeholder: 'ABC123', required: true,
    oninput: () => { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); },
  });
  const name = h('input', {
    id: 'team-name', type: 'text', maxlength: '30',
    autocomplete: 'off', placeholder: 'e.g. The Thinkers or Quiz Titans', required: true,
  });
  const go = h('button', { class: 'btn gold lg full', type: 'submit' }, 'Join Quiz Room →');

  const form = h('form', {
    class: 'card solid stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      go.disabled = true;
      go.textContent = 'Joining room…';
      try {
        const r = await api('POST', '/api/join', { code: code.value, teamName: name.value });
        localStorage.setItem(TEAM_KEY, r.token);
        location.hash = 'play';
      } catch (e) {
        err.textContent = e.message;
        go.disabled = false;
        go.textContent = 'Join Quiz Room →';
      }
    },
  },
  h('div', { class: 'row between' },
    h('h2', null, 'Enter Passcode & Team Name'),
    h('span', { class: 'pill lobby' }, 'Team Entry')),
  h('label', { for: 'code' }, '6-Character Room Passcode', code),
  h('label', { for: 'team-name' }, 'Team Name (2–30 characters)', name),
  err,
  go,
  h('p', { class: 'dim center', style: 'margin:0;font-size:.84rem' }, 'Are you the host? ', h('a', { href: '#admin', style: 'color:var(--gold-2);font-weight:600' }, 'Go to Admin Panel')));

  const rules = h('div', { class: 'card stack-sm' },
    h('h3', null, 'Before you start'),
    h('p', { class: 'muted', style: 'margin:0;font-size:.9rem' }, 'Review the competition rules while waiting for your match passcode.'),
    h('ul', { class: 'checklist' },
      h('li', null, h('b', null, '⏱'), h('div', null, h('strong', null, '7-Second Countdown'), 'Every question gives you exactly 7 seconds (or the host-configured limit) to answer.')),
      h('li', null, h('b', null, '🎯'), h('div', null, h('strong', null, '4 Multiple-Choice Options'), 'Pick A, B, C, or D by clicking — or use keyboard keys 1–4 / A–D for speed.')),
      h('li', null, h('b', null, '🔒'), h('div', null, h('strong', null, 'One Lock Per Question'), 'Your first choice locks immediately. Both teams unlock the reveal together.')),
      h('li', null, h('b', null, '📡'), h('div', null, h('strong', null, 'Admin-Paced Flow'), 'Stay on screen after each question — the next one launches live when the admin clicks Next.'))));

  mountShell('join', h('div', { class: 'wrap' },
    h('div', { class: 'dash-head' },
      h('span', { class: 'eyebrow' }, 'Player Dashboard'),
      h('h1', null, 'Ready to join your match?'),
      h('p', null, 'Enter the 6-character passcode provided by your quiz admin and choose your team name.')),
    h('div', { class: 'dash-grid' }, form, rules)));
  window.scrollTo(0, 0);
  code.focus();
}

// =====================================================================
// TEAM ARENA (LOBBY -> LIVE 7s MCQ -> WINNER)
// =====================================================================
async function teamRoute() {
  const token = localStorage.getItem(TEAM_KEY);
  if (!token) { location.hash = 'join'; return; }

  let lastState = null;
  let offset = 0;
  let submitting = false;
  let ringCtrl = null;
  let renderedKey = '';

  const leaveBtn = h('button', {
    class: 'btn ghost sm',
    onclick: async () => {
      if (await askConfirm('Leave this quiz room?', 'You can only rejoin if the room has not started and a slot is free.', 'Leave', true)) {
        localStorage.removeItem(TEAM_KEY);
        location.hash = 'join';
      }
    },
  }, 'Leave Room');

  async function refreshState() {
    try {
      const st = await api('GET', '/api/team/state', null, token);
      lastState = st;
      offset = st.room.serverNow - Date.now();
      renderTeamState(st);
    } catch (e) {
      if (e.status === 401) { localStorage.removeItem(TEAM_KEY); location.hash = 'join'; return; }
      mountShell('play', h('div', { class: 'wrap narrow center' },
        h('div', { class: 'card stack' },
          h('h2', null, 'Connection interrupted'),
          h('p', { class: 'error' }, e.message),
          h('button', { class: 'btn gold', onclick: refreshState }, 'Reconnect'))), leaveBtn);
    }
  }

  async function pickOption(questionId, optionIndex) {
    if (submitting || !lastState) return;
    const cur = lastState.currentQuestion;
    if (!cur || cur.id !== questionId || cur.myOptionIndex !== null) return;
    if (lastState.room.questionPhase !== 'active') return;
    submitting = true;
    try {
      const r = await api('POST', '/api/team/answer', { questionId, optionIndex }, token);
      if (r.state) {
        lastState = r.state;
        offset = r.state.room.serverNow - Date.now();
        renderTeamState(r.state);
      } else {
        await refreshState();
      }
    } catch (e) {
      await refreshState();
    } finally {
      submitting = false;
    }
  }

  function renderTeamState(st) {
    const { room, team, teams, currentQuestion: q } = st;

    // 1. LOBBY
    if (room.status === 'lobby') {
      const key = `lobby:${room.code}:${teams.map((t) => t.id).join(',')}`;
      if (key === renderedKey) return;
      renderedKey = key;
      ringCtrl = null;
      mountShell('play', h('div', { class: 'wrap medium' },
        h('div', { class: 'card stack' },
          h('div', { class: 'row between' },
            h('span', { class: 'eyebrow' }, h('span', { class: 'dot-live' }), 'Waiting Room'),
            h('span', { class: 'codechip' }, room.code)),
          h('div', null,
            h('p', { class: 'muted', style: 'margin:0 0 6px' }, room.name ? `Room: ${room.name}` : 'You have joined as'),
            h('h1', { style: 'font-size:clamp(1.9rem,4vw,2.6rem)' }, team.name)),
          h('div', { class: 'slots' }, [0, 1].map((i) => {
            const t = teams[i];
            return h('div', { class: `slot t${i + 1}` + (t ? ' filled' : '') },
              h('small', null, `Team ${i + 1}${t && t.id === team.id ? ' (You)' : ''}`),
              t ? h('strong', null, t.name) : h('span', { class: 'dim' }, 'Waiting for opponent…'));
          })),
          h('div', { class: 'status-banner wait' },
            h('span', null, teams.length < 2 ? 'Waiting for the second team to enter the passcode…' : 'Both teams are ready! Waiting for the admin to press Start Quiz.'),
            h('span', { class: 'pill running' }, `${room.questionTimeSec}s · ${room.totalQuestions} Qs`)))), leaveBtn, { hideFooter: true });
      return;
    }

    // 2. FINISHED
    if (room.status === 'finished') {
      const key = `finished:${room.code}:${teams.map((t) => t.score).join(',')}`;
      if (key === renderedKey) return;
      renderedKey = key;
      ringCtrl = null;
      const sorted = [...teams].sort((a, b) => b.score - a.score);
      const isTie = teams.length === 2 && teams[0].score === teams[1].score;
      const maxScore = sorted.length ? sorted[0].score : 0;
      const verdict = teams.length === 2
        ? (isTie ? `It's a tie at ${maxScore} marks each!` : `🏆 ${sorted[0].name} wins the competition!`)
        : 'Quiz complete!';

      mountShell('play', h('div', { class: 'wrap medium' },
        h('div', { class: 'card stack center' },
          h('span', { class: 'eyebrow', style: 'margin:0 auto' }, 'Final Results'),
          h('h1', { style: 'font-size:clamp(2rem,4.5vw,3rem)' }, verdict),
          h('p', { class: 'muted', style: 'margin:0' }, `${room.totalQuestions} questions played · ${room.questionTimeSec}s timer per question`),
          h('div', { class: 'podium-wrap' }, [0, 1].map((i) => {
            const t = teams[i];
            if (!t) return null;
            const win = !isTie && t.score === maxScore;
            return h('div', { class: `score-card t${i + 1}` + (win ? ' win' : '') },
              win ? h('span', { class: 'badge' }, 'Champion') : null,
              h('div', { class: 'name' }, t.name + (t.id === team.id ? ' (You)' : '')),
              h('div', { class: 'big-num' }, String(t.score), h('small', null, ` / ${room.totalQuestions}`)),
              h('div', { class: 'sub' }, `${t.answered} answered · Speed ${fmtSec(t.correctResponseMs)}`));
          })),
          h('div', { class: 'row', style: 'justify-content:center;margin-top:8px' },
            h('button', { class: 'btn gold', onclick: () => { localStorage.removeItem(TEAM_KEY); location.hash = 'home'; } }, 'Back to Home'),
            h('button', { class: 'btn ghost', onclick: () => { localStorage.removeItem(TEAM_KEY); location.hash = 'join'; } }, 'Join Another Quiz')))), leaveBtn);
      return;
    }

    // 3. RUNNING (LIVE 7s MCQ)
    if (!q) return;
    const isReview = room.questionPhase === 'review';
    const picked = q.myOptionIndex;
    const key = `run:${q.id}:${room.questionPhase}:${picked}:${teams.map((t) => `${t.answeredCurrent}:${t.score}`).join(',')}`;
    if (key === renderedKey) return;
    renderedKey = key;

    const hud = h('div', { class: 'arena-hud' },
      h('div', { class: 'arena-score-pair' }, teams.map((t, i) =>
        h('div', { class: `hud-team t${i + 1}` + (t.id === team.id ? ' me' : '') },
          h('span', null, t.name),
          h('span', { class: 'pts' }, String(t.score)),
          t.answeredCurrent && !isReview ? h('span', { class: 'success-text', title: 'Locked in' }, '✓') : null))),
      h('span', { class: 'codechip' }, room.code));

    ringCtrl = makeRingTimer(room.questionTimeSec);
    const limitMs = room.questionTimeSec * 1000;
    if (isReview || !room.questionDeadline) ringCtrl.update(0, limitMs, true);
    else ringCtrl.update(room.questionDeadline - (Date.now() + offset), limitMs, false);

    const optButtons = (q.options || []).map((optText, i) => {
      const cls = ['opt-btn', 'k' + i];
      let tag = '';
      if (isReview) {
        if (i === q.correctIndex) { cls.push('correct'); tag = '✓ Correct'; }
        else if (i === picked) { cls.push('wrong'); tag = 'Your pick'; }
        else cls.push('dimmed');
      } else if (picked !== null) {
        if (i === picked) { cls.push('selected'); tag = 'Locked'; }
        else cls.push('dimmed');
      }
      return h('button', {
        type: 'button',
        class: cls.join(' '),
        disabled: isReview || picked !== null,
        onclick: () => pickOption(q.id, i),
      },
      h('span', { class: 'opt-key' }, LETTERS[i]),
      h('span', null, optText),
      tag ? h('span', { class: 'opt-tag' }, tag) : null);
    });

    let banner;
    if (isReview) {
      if (picked === q.correctIndex) {
        banner = h('div', { class: 'status-banner good' },
          h('span', null, `✓ Correct! You answered in ${fmtSec(q.myResponseMs)}.`),
          h('span', null, 'Waiting for admin to launch next question…'));
      } else if (picked !== null) {
        banner = h('div', { class: 'status-banner bad' },
          h('span', null, `✗ Incorrect. Correct answer: ${LETTERS[q.correctIndex]}.`),
          h('span', null, 'Waiting for admin to launch next question…'));
      } else {
        banner = h('div', { class: 'status-banner bad' },
          h('span', null, `⏱ Time's up! Correct answer: ${LETTERS[q.correctIndex]}.`),
          h('span', null, 'Waiting for admin to launch next question…'));
      }
    } else if (picked !== null) {
      banner = h('div', { class: 'status-banner wait' },
        h('span', null, `🔒 Locked in option ${LETTERS[picked]} in ${fmtSec(q.myResponseMs)}.`),
        h('span', null, 'Waiting for timer / opponent…'));
    } else {
      banner = h('div', { class: 'status-banner' },
        h('span', null, 'Choose fast! Click an option or press 1–4 / A–D.'),
        h('span', { class: 'muted' }, `${room.questionTimeSec}s timer`));
    }

    const stage = h('div', { class: 'question-stage' },
      h('div', { class: 'stage-top' },
        h('div', { class: 'q-meta' },
          h('span', { class: 'q-num' }, `Question ${q.number} of ${room.totalQuestions}`),
          h('span', { class: 'pill lobby' }, q.roundName)),
        ringCtrl.root),
      ringCtrl.strip,
      h('h1', { class: 'q-prompt' }, q.q),
      h('div', { class: 'mcq-grid' }, optButtons),
      banner);

    mountShell('play', h('div', { class: 'wrap medium' }, hud, stage), leaveBtn, { hideFooter: true });
  }

  // Smooth countdown tick (every 100ms)
  every(() => {
    if (!lastState || !ringCtrl) return;
    if (lastState.room.status !== 'running' || lastState.room.questionPhase !== 'active' || !lastState.room.questionDeadline) return;
    const leftMs = lastState.room.questionDeadline - (Date.now() + offset);
    ringCtrl.update(leftMs, lastState.room.questionTimeSec * 1000, leftMs <= 0);
    if (leftMs <= 0) refreshState();
  }, 100);

  // Keyboard shortcuts: 1-4 or A-D
  listenKey((ev) => {
    if (!lastState || lastState.room.status !== 'running' || lastState.room.questionPhase !== 'active') return;
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    const k = ev.key.toLowerCase();
    const map = { '1': 0, a: 0, '2': 1, b: 1, '3': 2, c: 2, '4': 3, d: 3 };
    if (k in map && lastState.currentQuestion) pickOption(lastState.currentQuestion.id, map[k]);
  });

  // Real-time SSE + safety fallback poll
  connectSSE(`/api/events?role=team&token=${encodeURIComponent(token)}`, () => refreshState());
  every(refreshState, 2500);
  refreshState();
}

// =====================================================================
// ADMIN PANEL
// =====================================================================
function adminRoute(parts) {
  const token = sessionStorage.getItem(ADMIN_KEY);
  if (!token) return adminLoginView();
  if (parts[1]) return adminRoomView(parts[1].toUpperCase(), token);
  return adminListView(token);
}

function adminOut() {
  sessionStorage.removeItem(ADMIN_KEY);
  location.hash = 'admin';
  route();
}

function adminLoginView() {
  const err = h('p', { class: 'error', role: 'alert' });
  const pw = h('input', { id: 'pw', type: 'password', autocomplete: 'current-password', placeholder: 'Enter admin password', required: true });
  const form = h('form', {
    class: 'card solid stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      try {
        const r = await api('POST', '/api/admin/login', { password: pw.value });
        sessionStorage.setItem(ADMIN_KEY, r.token);
        route();
      } catch (e) { err.textContent = e.message; }
    },
  },
  h('span', { class: 'eyebrow', style: 'width:fit-content' }, 'Quiz Host'),
  h('h1', { style: 'font-size:2rem' }, 'Admin Sign-In'),
  h('p', { class: 'muted', style: 'margin:0;font-size:.92rem' }, 'Create quiz rooms, manage 4-option questions, and control the live 7-second timer.'),
  h('label', { for: 'pw' }, 'Admin Password', pw),
  err,
  h('button', { class: 'btn gold lg full', type: 'submit' }, 'Sign In to Dashboard →'));

  mountShell('admin', h('div', { class: 'wrap narrow' }, form));
  window.scrollTo(0, 0);
  pw.focus();
}

function adminListView(token) {
  const list = h('div', { class: 'stack-sm' });
  const err = h('p', { class: 'error', role: 'alert' });
  const name = h('input', { id: 'room-name', type: 'text', maxlength: '60', placeholder: 'e.g. Grand Finale 2026' });
  const qSec = h('input', { id: 'room-sec', type: 'number', min: '3', max: '60', value: String(siteInfo.defaultQuestionTimeSec || 7) });
  const modeSel = h('select', { id: 'room-mode' },
    h('option', { value: 'default' }, `All ${siteInfo.totalQuestions} default MCQ questions (${siteInfo.rounds.length} rounds)`),
    h('option', { value: 'rounds' }, 'Choose specific rounds'),
    h('option', { value: 'custom' }, 'Start blank (only my custom admin questions)'));

  const roundChecks = siteInfo.rounds.map((r) => {
    const cb = h('input', { type: 'checkbox', value: String(r.index), checked: true });
    return { cb, el: h('label', { class: 'check-chip' }, cb, h('span', null, `${r.name} (${r.total})`)) };
  });
  const roundsBox = h('div', { class: 'rounds-checks', style: 'display:none' }, roundChecks.map((x) => x.el));
  modeSel.addEventListener('change', () => {
    roundsBox.style.display = modeSel.value === 'rounds' ? 'grid' : 'none';
  });

  const create = h('form', {
    class: 'card solid stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      const selectedRounds = roundChecks.filter((x) => x.cb.checked).map((x) => Number(x.cb.value));
      if (modeSel.value === 'rounds' && !selectedRounds.length) {
        err.textContent = 'Select at least one round.';
        return;
      }
      try {
        const r = await api('POST', '/api/admin/rooms', {
          name: name.value,
          questionTimeSec: Number(qSec.value) || 7,
          mode: modeSel.value,
          selectedRounds,
        }, token);
        location.hash = 'admin/' + r.code;
      } catch (e) { err.textContent = e.message; }
    },
  },
  h('div', { class: 'row between' },
    h('h2', null, 'Create New Quiz Room'),
    h('span', { class: 'pill running' }, '7s Default')),
  h('div', { class: 'two-col' },
    h('label', { for: 'room-name' }, 'Quiz Name (optional)', name),
    h('label', { for: 'room-sec' }, 'Seconds per Question (3–60)', qSec)),
  h('label', { for: 'room-mode' }, 'Question Set', modeSel),
  roundsBox,
  err,
  h('button', { class: 'btn gold lg', type: 'submit' }, 'Create Room & Generate Passcode →'));

  async function load() {
    try {
      const { rooms } = await api('GET', '/api/admin/rooms', null, token);
      if (!rooms.length) {
        list.replaceChildren(h('div', { class: 'card center muted' }, 'No quiz rooms yet. Create one above to get a passcode.'));
        return;
      }
      list.replaceChildren(...rooms.map((r) => h('a', { class: 'room-card', href: '#admin/' + r.code },
        h('div', { class: 'stack-sm', style: 'gap:4px' },
          h('div', { class: 'row' }, h('span', { class: 'codechip' }, r.code), r.name ? h('strong', null, r.name) : null),
          h('span', { class: 'muted', style: 'font-size:.88rem' },
            `${r.teams.length ? r.teams.map((t) => t.name).join(' vs ') : 'Waiting for teams'} · ${r.totalQuestions} Qs · ${r.questionTimeSec}s/Q`)),
        h('span', { class: 'pill ' + r.status }, r.status === 'lobby' ? 'Lobby' : r.status === 'running' ? 'Live' : 'Finished'))));
    } catch (e) { if (e.status === 401) adminOut(); }
  }

  const outBtn = h('button', { class: 'btn ghost sm', onclick: adminOut }, 'Sign Out');
  mountShell('admin', h('div', { class: 'wrap medium' },
    h('div', { class: 'dash-head' },
      h('span', { class: 'eyebrow' }, 'Host Console'),
      h('h1', null, 'Admin Dashboard'),
      h('p', null, 'Create a room, share the passcode with two teams, and run a live 7-second MCQ quiz.')),
    create,
    h('h2', { style: 'margin:32px 0 12px' }, 'Your Quiz Rooms'),
    list), outBtn);
  load();
  every(load, 5000);
}

function adminRoomView(code, token) {
  const openRounds = new Set();
  let lastData = null;
  let offset = 0;
  let ringCtrl = null;
  let editingQ = null; // null or question object being edited
  let showAddForm = false;

  const outBtn = h('div', { class: 'header-actions' },
    h('a', { class: 'btn ghost sm', href: '#admin' }, '← All Rooms'),
    h('button', { class: 'btn ghost sm', onclick: adminOut }, 'Sign Out'));

  async function act(path, body, method) {
    try {
      await api(method || 'POST', `/api/admin/rooms/${code}${path}`, body, token);
      await load();
    } catch (e) {
      if (e.status === 401) return adminOut();
      await showAlert('Action failed', e.message);
    }
  }

  function questionEditorCard() {
    const err = h('p', { class: 'error', role: 'alert' });
    const qInput = h('textarea', { placeholder: 'Type the question text here…', required: true });
    const rInput = h('input', { type: 'text', maxlength: '60', value: editingQ ? editingQ.roundName : 'Admin Questions', placeholder: 'Round name' });
    const opts = [0, 1, 2, 3].map((i) => h('input', { type: 'text', maxlength: '300', placeholder: `Option ${LETTERS[i]}`, required: true }));
    const correctSel = h('select', null, LETTERS.map((l, i) => h('option', { value: String(i) }, `Option ${l} is correct`)));

    if (editingQ) {
      qInput.value = editingQ.q;
      (editingQ.options || []).forEach((o, i) => { if (opts[i]) opts[i].value = o; });
      correctSel.value = String(editingQ.correctIndex || 0);
    }

    return h('form', {
      class: 'card solid stack',
      onsubmit: async (ev) => {
        ev.preventDefault();
        err.textContent = '';
        const payload = {
          q: qInput.value.trim(),
          roundName: rInput.value.trim() || 'Admin Questions',
          options: opts.map((o) => o.value.trim()),
          correctIndex: Number(correctSel.value),
        };
        try {
          if (editingQ) await api('PUT', `/api/admin/rooms/${code}/questions/${editingQ.id}`, payload, token);
          else await api('POST', `/api/admin/rooms/${code}/questions`, payload, token);
          editingQ = null;
          showAddForm = false;
          await load();
        } catch (e) { err.textContent = e.message; }
      },
    },
    h('div', { class: 'row between' },
      h('h3', null, editingQ ? `Edit Question #${editingQ.number}` : 'Add Admin MCQ Question'),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { editingQ = null; showAddForm = false; if (lastData) render(lastData); } }, 'Close')),
    h('label', null, 'Question', qInput),
    h('div', { class: 'two-col' },
      h('label', null, 'Round / Category', rInput),
      h('label', null, 'Correct Option', correctSel)),
    h('div', { class: 'two-col' }, opts.map((o, i) => h('label', null, `Option ${LETTERS[i]}`, o))),
    err,
    h('div', { class: 'row' },
      h('button', { class: 'btn gold', type: 'submit' }, editingQ ? 'Save Changes' : 'Add Question')));
  }

  function render(d) {
    lastData = d;
    offset = d.serverNow - Date.now();
    const { room, teams, questions, rounds, total } = d;
    const isRunning = room.status === 'running';
    const isLobby = room.status === 'lobby';
    const isFinished = room.status === 'finished';
    const curQ = isRunning && room.currentIndex >= 0 ? questions[room.currentIndex] : null;
    const isReview = room.questionPhase === 'review';

    const copyBtn = h('button', {
      class: 'btn ghost sm',
      onclick: async (ev) => {
        try { await navigator.clipboard.writeText(room.code); ev.target.textContent = 'Copied!'; }
        catch { ev.target.textContent = room.code; }
      },
    }, 'Copy Passcode');

    const topHero = h('div', { class: 'code-hero' },
      h('div', { class: 'stack-sm', style: 'gap:8px' },
        h('div', { class: 'row' },
          h('span', { class: 'pill ' + room.status }, isLobby ? 'Waiting for Teams' : isRunning ? '● Live' : 'Finished'),
          room.name ? h('strong', null, room.name) : null,
          h('span', { class: 'pill' }, `${room.questionTimeSec}s / Q · ${total} Qs`)),
        h('div', { class: 'code-big' }, room.code),
        h('span', { class: 'muted', style: 'font-size:.9rem' }, 'Teams open ', h('strong', { style: 'color:#fff' }, `${location.origin}/#join`), ' and enter this passcode.')),
      h('div', { class: 'row' },
        copyBtn,
        isLobby ? h('button', {
          class: 'btn gold lg',
          disabled: teams.length !== 2 || !total,
          onclick: () => act('/start'),
        }, teams.length === 2 ? 'Start Quiz Now →' : `Start Quiz (${teams.length}/2 teams)`) : null,
        isRunning ? h('button', {
          class: 'btn danger sm',
          onclick: async () => {
            if (await askConfirm('End quiz now?', 'Finish immediately and reveal the final winner scoreboard.', 'End Quiz', true)) act('/end');
          },
        }, 'End Quiz') : null,
        h('button', {
          class: 'btn danger sm',
          onclick: async () => {
            if (await askConfirm('Delete this room?', 'The passcode, teams, and answers will be permanently removed.', 'Delete', true)) {
              await api('DELETE', `/api/admin/rooms/${code}`, null, token);
              location.hash = 'admin';
            }
          },
        }, 'Delete')));

    const sections = [topHero];

    // Live Question Controller
    if (isRunning && curQ) {
      ringCtrl = makeRingTimer(room.questionTimeSec);
      const limitMs = room.questionTimeSec * 1000;
      if (isReview || !room.questionDeadline) ringCtrl.update(0, limitMs, true);
      else ringCtrl.update(room.questionDeadline - (Date.now() + offset), limitMs, false);

      const isLast = room.currentIndex + 1 >= total;
      const controllerCard = h('div', { class: 'card solid' },
        h('div', { class: 'stage-top' },
          h('div', { class: 'q-meta' },
            h('div', { class: 'row' },
              h('span', { class: 'q-num' }, `Question ${curQ.number} of ${total}`),
              h('span', { class: 'pill ' + (isReview ? 'finished' : 'running') }, isReview ? 'Locked · Reveal' : 'Active Countdown')),
            h('span', { class: 'muted', style: 'font-size:.86rem' }, curQ.roundName)),
          ringCtrl.root),
        ringCtrl.strip,
        h('h2', { style: 'font-size:1.45rem;margin-bottom:4px' }, curQ.q),
        h('div', { class: 'admin-opts' }, (curQ.options || []).map((o, i) =>
          h('div', { class: 'admin-opt' + (i === curQ.correctIndex ? ' right' : '') },
            h('b', null, LETTERS[i]),
            h('span', null, o),
            i === curQ.correctIndex ? h('span', { class: 'success-text', style: 'margin-left:auto;font-size:.78rem;font-weight:700' }, '✓ Key') : null))),
        h('div', { class: 'row' },
          !isReview ? h('button', { class: 'btn teal', onclick: () => act('/reveal') }, 'Lock / Reveal Now') : null,
          h('button', { class: 'btn gold', onclick: () => act('/next') }, isLast ? 'Finish & Show Winner →' : 'Next Question →'),
          h('button', { class: 'btn ghost sm', onclick: () => act('/restart-timer', { clearAnswers: true }) }, `Restart ${room.questionTimeSec}s Timer`),
          room.currentIndex > 0 ? h('button', { class: 'btn ghost sm', onclick: () => act('/prev') }, '← Prev') : null));

      const liveStatusCard = h('div', { class: 'card stack-sm' },
        h('h3', null, 'Live Team Status'),
        teams.map((t, i) => {
          const picked = t.pickedCurrent !== null ? LETTERS[t.pickedCurrent] : null;
          const statusText = t.answeredCurrent
            ? `Answered ${picked || ''} (${fmtSec(t.responseMsCurrent)})`
            : isReview ? 'No answer' : 'Thinking…';
          return h('div', { class: `live-team-row t${i + 1}` },
            h('div', null,
              h('strong', null, t.name),
              h('div', { class: t.answeredCurrent ? 'success-text' : 'muted', style: 'font-size:.82rem' }, statusText)),
            h('div', { style: 'text-align:right' },
              h('strong', { style: 'font-family:var(--display);font-size:1.45rem;color:var(--gold-2)' }, String(t.score)),
              h('div', { class: 'dim', style: 'font-size:.72rem' }, 'marks')));
        }),
        h('p', { class: 'dim', style: 'margin:6px 0 0;font-size:.8rem' }, 'When both teams answer, the question locks automatically.'));

      sections.push(h('div', { class: 'admin-control-grid' }, controllerCard, liveStatusCard));
    } else {
      ringCtrl = null;
    }

    // Team Slots (Lobby) OR Scoreboard (Finished)
    if (isLobby) {
      sections.push(h('div', { class: 'card stack-sm' },
        h('div', { class: 'row between' },
          h('h2', null, 'Teams Joined'),
          h('span', { class: 'muted', style: 'font-size:.88rem' }, `${teams.length} of 2`)),
        h('div', { class: 'slots' }, [0, 1].map((i) => {
          const t = teams[i];
          return h('div', { class: `slot t${i + 1}` + (t ? ' filled' : '') },
            h('small', null, `Team ${i + 1}`),
            t ? h('strong', null, t.name) : h('span', { class: 'dim' }, 'Waiting to join…'));
        }))));
    }

    if (isFinished && teams.length) {
      const sorted = [...teams].sort((a, b) => b.score - a.score);
      const isTie = teams.length === 2 && teams[0].score === teams[1].score;
      const maxScore = sorted[0].score;
      const verdict = teams.length === 2
        ? (isTie ? `It is a tie at ${maxScore} marks each!` : `🏆 ${sorted[0].name} wins, ${sorted[0].score} to ${sorted[1].score}!`)
        : 'Quiz complete.';
      sections.push(
        h('p', { class: 'verdict' }, verdict),
        h('div', { class: 'podium-wrap', style: 'margin-bottom:24px' }, teams.map((t, i) => {
          const win = teams.length === 2 && !isTie && t.score === maxScore;
          return h('div', { class: `score-card t${i + 1}` + (win ? ' win' : '') },
            win ? h('span', { class: 'badge' }, 'Winner') : null,
            h('div', { class: 'name' }, t.name),
            h('div', { class: 'big-num' }, String(t.score), h('small', null, ` / ${total}`)),
            h('div', { class: 'sub' }, `${t.answered} answered · Speed ${fmtSec(t.correctResponseMs)}`));
        })));
    }

    // Admin Question Manager (always accessible in lobby & running!)
    if (showAddForm || editingQ) sections.push(questionEditorCard());

    const qHeader = h('div', { class: 'row between', style: 'margin:24px 0 12px' },
      h('div', null,
        h('h2', null, `Questions Queue (${total})`),
        h('p', { class: 'muted', style: 'margin:4px 0 0;font-size:.88rem' }, 'Add custom 4-option MCQ questions, edit any item, or jump straight to a question during the match.')),
      !showAddForm && !editingQ ? h('button', {
        class: 'btn teal sm',
        onclick: () => { showAddForm = true; editingQ = null; render(lastData); },
      }, '+ Add Admin Question') : null);

    sections.push(qHeader);

    if (!questions.length) {
      sections.push(h('div', { class: 'card center muted' }, 'No questions yet. Click "+ Add Admin Question" to create your first 4-option MCQ.'));
    } else if (isLobby || isRunning) {
      const qPreviewList = h('details', { class: 'round', open: isLobby || questions.length <= 12 },
        h('summary', null, `Manage Questions (${questions.length} total)`, h('span', { class: 'muted', style: 'font-size:.84rem' }, 'Click to expand / collapse')),
        h('div', { class: 'stack-sm', style: 'padding:0 16px 16px' }, questions.map((q, idx) =>
          h('div', { class: 'q-list-item' + (isRunning && idx === room.currentIndex ? ' active' : '') },
            h('div', { style: 'flex:1;min-width:0' },
              h('div', { class: 'row', style: 'gap:8px;margin-bottom:4px' },
                h('strong', { style: 'color:var(--gold-2)' }, `Q${q.number}`),
                h('span', { class: 'pill' }, q.roundName),
                q.isCustom ? h('span', { class: 'pill custom' }, 'Admin') : null),
              h('div', { style: 'font-weight:600;margin-bottom:4px' }, q.q),
              h('div', { class: 'muted', style: 'font-size:.82rem' },
                (q.options || []).map((o, oi) => `${LETTERS[oi]}: ${o}${oi === q.correctIndex ? ' ✓' : ''}`).join('  ·  '))),
            h('div', { class: 'row', style: 'gap:6px;flex-shrink:0' },
              isRunning ? h('button', { class: 'btn gold sm', onclick: () => act('/jump', { index: idx }) }, 'Push Live') : null,
              h('button', { class: 'btn ghost sm', onclick: () => { editingQ = q; showAddForm = false; render(lastData); window.scrollTo({ top: 0, behavior: 'smooth' }); } }, 'Edit'),
              h('button', {
                class: 'btn danger sm',
                onclick: async () => {
                  if (await askConfirm(`Delete Q${q.number}?`, q.q, 'Delete', true)) act(`/questions/${q.id}`, null, 'DELETE');
                },
              }, 'Del'))))));
      sections.push(qPreviewList);
    }

    // Answers & Marking Table by Round
    if (!isLobby && teams.length) {
      sections.push(h('h2', { style: 'margin:28px 0 4px' }, 'Answers & Marking Breakdown'));
      sections.push(h('p', { class: 'muted', style: 'margin:0 0 8px;font-size:.88rem' }, 'Click any ✓ / ✗ mark to override it manually.'));
      rounds.forEach((r, ri) => {
        const rq = questions.filter((q) => (q.roundName || 'Admin Questions') === r.name);
        const rScore = (t) => rq.filter((q) => t.results[q.id]?.correct).length;
        const det = h('details', { class: 'round', open: openRounds.has(ri) || isFinished && ri === 0 },
          h('summary', null,
            h('span', null, r.name),
            h('span', { class: 'muted', style: 'font-size:.84rem' }, teams.map((t) => `${t.name} ${rScore(t)}/${rq.length}`).join('  ·  '))),
          h('div', { class: 'tablewrap' }, h('table', null,
            h('thead', null, h('tr', null,
              h('th', { class: 'num' }, '#'),
              h('th', null, 'Question'),
              h('th', null, 'Correct Answer'),
              teams.map((t) => h('th', null, t.name)))),
            h('tbody', null, rq.map((q) => h('tr', null,
              h('td', { class: 'num' }, String(q.number)),
              h('td', null, q.q),
              h('td', { class: 'right-col' }, q.answer),
              teams.map((t) => {
                const res = t.results[q.id] || { given: '', correct: false, auto: false, override: null };
                return h('td', null,
                  h('div', { class: 'ans' },
                    res.given ? h('span', null, res.given) : h('span', { class: 'blank' }, 'No answer'),
                    h('button', {
                      class: 'mark ' + (res.correct ? 'ok' : 'no'),
                      title: 'Click to toggle mark',
                      onclick: () => act('/override', {
                        teamId: t.id,
                        questionId: q.id,
                        correct: (!res.correct) === res.auto ? null : !res.correct,
                      }),
                    }, res.correct ? '✓' : '✗')),
                  res.override !== null ? h('span', { class: 'edited' }, 'Overridden') : null);
              })))))));
        det.addEventListener('toggle', () => { if (det.open) openRounds.add(ri); else openRounds.delete(ri); });
        sections.push(det);
      });
    }

    mountShell('admin', h('div', { class: 'wrap' }, sections), outBtn);
  }

  async function load() {
    try { render(await api('GET', `/api/admin/rooms/${code}`, null, token)); }
    catch (e) {
      if (e.status === 401) return adminOut();
      if (e.status === 404) { location.hash = 'admin'; return; }
    }
  }

  // Smooth countdown on Admin controller
  every(() => {
    if (!lastData || !ringCtrl) return;
    if (lastData.room.status !== 'running' || lastData.room.questionPhase !== 'active' || !lastData.room.questionDeadline) return;
    const leftMs = lastData.room.questionDeadline - (Date.now() + offset);
    ringCtrl.update(leftMs, lastData.room.questionTimeSec * 1000, leftMs <= 0);
  }, 100);

  connectSSE(`/api/events?role=admin&token=${encodeURIComponent(token)}&code=${encodeURIComponent(code)}`, () => load());
  every(load, 4000);
  load();
}
