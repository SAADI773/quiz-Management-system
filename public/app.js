'use strict';
// Quiz competition front end. Three screens: team join/quiz, admin sign-in, admin dashboard.
const app = document.getElementById('app');
const dlg = document.getElementById('dlg');
const TEAM_KEY = 'quiz.team';
const ADMIN_KEY = 'quiz.admin';

// ---------- helpers ----------
// All text goes in through textContent, so names and answers can never run as markup.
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

const intervals = [];
function every(fn, ms) { intervals.push(setInterval(fn, ms)); }
function stopAll() { intervals.splice(0).forEach(clearInterval); }

function mount(...nodes) {
  const y = window.scrollY;
  app.replaceChildren(...nodes.flat().filter(Boolean));
  window.scrollTo(0, y);
}

function askConfirm(title, message, okLabel, danger) {
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); resolve(v); };
    dlg.replaceChildren(
      h('h2', null, title),
      h('p', null, message),
      h('div', { class: 'row' },
        h('button', { class: 'btn' + (danger ? ' danger' : ''), onclick: () => done(true) }, okLabel),
        h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Cancel'))
    );
    dlg.onclose = () => resolve(false);
    dlg.showModal();
  });
}

const fmtClock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};

function header(rightNodes) {
  return h('div', { class: 'stage' },
    h('div', { class: 'bar' },
      h('a', { class: 'brand', href: '#' }, h('i'), 'Quiz Competition'),
      h('div', { class: 'row' }, rightNodes)));
}

// ---------- router ----------
window.addEventListener('hashchange', route);
route();

function route() {
  stopAll();
  const hash = location.hash.slice(1);
  if (hash === 'admin' || hash.startsWith('admin/')) return adminRoute(hash.split('/'));
  return teamRoute();
}

// =====================================================================
// TEAM SIDE
// =====================================================================
async function teamRoute() {
  const token = localStorage.getItem(TEAM_KEY);
  if (!token) return joinView();
  try {
    const st = await api('GET', '/api/team/state', null, token);
    renderTeam(st, token);
  } catch (e) {
    if (e.status === 401) { localStorage.removeItem(TEAM_KEY); return joinView(); }
    mount(header(), h('div', { class: 'wrap narrow' }, h('p', { class: 'error' }, 'Cannot reach the server. ' + e.message),
      h('button', { class: 'btn', onclick: teamRoute }, 'Try again')));
  }
}

function joinView() {
  const err = h('p', { class: 'error', role: 'alert' });
  const code = h('input', { id: 'code', class: 'code-input', type: 'text', maxlength: '6', autocomplete: 'off', placeholder: 'ABC123', required: true });
  const name = h('input', { id: 'team-name', type: 'text', maxlength: '30', autocomplete: 'off', placeholder: 'For example: The Thinkers', required: true });
  const go = h('button', { class: 'btn gold', type: 'submit' }, 'Join the quiz');
  const form = h('form', { class: 'card stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    go.disabled = true;
    try {
      const r = await api('POST', '/api/join', { code: code.value, teamName: name.value });
      localStorage.setItem(TEAM_KEY, r.token);
      teamRoute();
    } catch (e) { err.textContent = e.message; go.disabled = false; }
  } },
    h('h2', null, 'Join as a team'),
    h('label', { for: 'code' }, 'Quiz code', code),
    h('label', { for: 'team-name' }, 'Team name', name),
    err, go);
  mount(
    h('div', { class: 'stage' },
      h('div', { class: 'bar' },
        h('a', { class: 'brand', href: '#' }, h('i'), 'Quiz Competition'),
        h('a', { class: 'link', href: '#admin' }, 'Admin')),
      h('div', { class: 'hero' },
        h('h1', null, 'General Knowledge Quiz'),
        h('p', null, 'Two teams, 50 questions, five rounds. Enter the code from your quiz host and choose a team name.'))),
    h('div', { class: 'wrap narrow' }, form));
  code.focus();
}

function renderTeam(st, token) {
  if (st.team.submitted) return submittedView(st, token);
  if (st.room.status === 'lobby') return lobbyView(st, token);
  if (st.room.status === 'running') return quizView(st, token);
  return submittedView(st, token);
}

function slotsFor(teams) {
  return h('div', { class: 'slots' }, [0, 1].map((i) => {
    const t = teams[i];
    return h('div', { class: `slot t${i + 1}` + (t ? ' filled' : '') },
      h('small', null, 'Team ' + (i + 1)),
      t ? h('strong', null, t.name) : h('span', { class: 'muted' }, 'Waiting to join'));
  }));
}

function lobbyView(st, token) {
  const paint = (s) => mount(
    header(),
    h('div', { class: 'stage' }, h('div', { class: 'hero', style: 'padding-top:8px' },
      h('p', { style: 'margin:0' }, 'You are in as'),
      h('h1', { style: 'font-size:2rem' }, s.team.name),
      h('p', null, 'Quiz code ', h('span', { class: 'codechip' }, s.room.code)))),
    h('div', { class: 'wrap' },
      h('div', { class: 'card stack' },
        h('h2', null, s.teams.length < 2 ? 'Waiting for the other team' : 'Both teams are in'),
        slotsFor(s.teams),
        h('p', { class: 'muted', style: 'margin:0' }, 'The quiz starts when the admin presses Start. This page updates by itself.'))));
  paint(st);
  every(async () => {
    try {
      const s = await api('GET', '/api/team/state', null, token);
      if (s.room.status !== 'lobby' || s.team.submitted) return teamRoute();
      paint(s);
    } catch (e) { if (e.status === 401) { localStorage.removeItem(TEAM_KEY); route(); } }
  }, 2000);
}

function quizView(st, token) {
  const answers = { ...(st.answers || {}) };
  const qs = st.questions;
  const total = qs.length;
  const offset = st.room.serverNow - Date.now();
  const deadline = st.room.deadline;
  let saveTimer = null;
  let submitting = false;

  const count = () => Object.values(answers).filter((v) => v && v.trim()).length;
  const saveState = h('span', { class: 'save' }, 'Answers save as you type');
  const answered = h('span', null);
  const bar = h('i', { style: 'width:0%' });
  const timer = h('span', { class: 'timer' });
  const refreshCount = () => {
    answered.textContent = `${count()} of ${total} answered`;
    bar.style.width = (count() / total * 100) + '%';
  };

  async function flush() {
    clearTimeout(saveTimer);
    saveState.textContent = 'Saving…';
    try {
      await api('PUT', '/api/team/answers', { answers }, token);
      saveState.textContent = 'Saved';
    } catch (e) {
      if (e.status === 409) return teamRoute();
      saveState.textContent = 'Not saved. Retrying…';
      saveTimer = setTimeout(flush, 3000);
    }
  }
  const scheduleSave = () => { clearTimeout(saveTimer); saveState.textContent = 'Typing…'; saveTimer = setTimeout(flush, 700); };

  async function submit() {
    if (submitting) return;
    submitting = true;
    clearTimeout(saveTimer);
    try {
      await api('POST', '/api/team/submit', { answers }, token);
      teamRoute();
    } catch (e) {
      submitting = false;
      if (e.status === 409) return teamRoute();
      saveState.textContent = 'Could not submit: ' + e.message;
    }
  }
  async function askSubmit() {
    const left = total - count();
    const ok = await askConfirm('Submit your answers?',
      (left ? `${left} question${left === 1 ? ' is' : 's are'} still blank. ` : 'All questions are answered. ') + 'You cannot change answers after submitting.',
      'Submit now');
    if (ok) submit();
  }

  // build question list by round
  const content = [];
  const jump = h('div', { class: 'jump' });
  let lastRound = -1;
  qs.forEach((q) => {
    if (q.round !== lastRound) {
      lastRound = q.round;
      const id = 'round-' + q.round;
      jump.append(h('a', { href: '#' + id, onclick: (e) => { e.preventDefault(); document.getElementById(id).scrollIntoView({ behavior: 'smooth' }); } }, 'Round ' + (q.round + 1)));
      content.push(h('div', { class: 'round-h', id }, h('h2', null, `Round ${q.round + 1}`), h('span', null, q.roundName)));
    }
    const input = h('input', { id: 'in-' + q.id, type: 'text', maxlength: '300', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: answers[q.id] || '', placeholder: 'Type your answer', 'aria-label': 'Answer to question ' + q.number });
    if (answers[q.id]) input.classList.add('filled');
    input.addEventListener('input', () => {
      answers[q.id] = input.value;
      input.classList.toggle('filled', !!input.value.trim());
      refreshCount();
      scheduleSave();
    });
    content.push(h('div', { class: 'card q' }, h('div', { class: 'qt' }, h('span', { class: 'n' }, q.number + '.'), h('span', null, q.q)), input));
  });

  let autoDone = false;
  const tick = () => {
    if (!deadline) return;
    const left = deadline - (Date.now() + offset);
    timer.textContent = fmtClock(left);
    timer.classList.toggle('low', left < 60000);
    if (left <= 0 && !autoDone) { autoDone = true; submit(); }
  };

  mount(
    h('div', { class: 'sticky' },
      h('div', { class: 'bar' },
        h('div', null, h('strong', null, st.team.name), h('br'), answered),
        h('div', { class: 'row' }, saveState, deadline ? timer : null,
          h('button', { class: 'btn gold small', onclick: askSubmit }, 'Submit'))),
      h('div', { class: 'progress' }, bar)),
    h('div', { class: 'wrap narrow', style: 'max-width:760px' }, jump, content,
      h('div', { class: 'card center', style: 'margin-top:24px' },
        h('p', { style: 'margin-top:0' }, 'Finished all the rounds?'),
        h('button', { class: 'btn gold', onclick: askSubmit }, 'Submit answers'))));
  refreshCount();
  if (deadline) { tick(); every(tick, 500); }
  // If the admin ends the quiz early, move this team on.
  every(async () => {
    try {
      const s = await api('GET', '/api/team/state', null, token);
      if (s.team.submitted || s.room.status !== 'running') teamRoute();
    } catch { /* keep going */ }
  }, 5000);
}

function submittedView(st, token) {
  const paint = (s) => {
    const other = s.teams.find((t) => t.id !== s.team.id);
    const bothDone = s.teams.length === 2 && s.teams.every((t) => t.submitted);
    mount(
      header(h('button', { class: 'link', onclick: () => { localStorage.removeItem(TEAM_KEY); location.hash = ''; route(); } }, 'Leave quiz')),
      h('div', { class: 'wrap narrow' },
        h('div', { class: 'card center stack' },
          h('div', { class: 'big-check' }, '✓'),
          h('h2', null, 'Answers submitted'),
          h('p', { class: 'muted', style: 'margin:0' }, `Well done, ${s.team.name}. The admin will announce the marks.`),
          other ? h('p', { style: 'margin:0' }, other.name + (other.submitted ? ' has submitted too.' : ' is still answering.')) : null,
          bothDone ? h('p', { class: 'muted', style: 'margin:0' }, 'Both teams have finished.') : null)));
  };
  paint(st);
  every(async () => {
    try { paint(await api('GET', '/api/team/state', null, token)); } catch { /* ignore */ }
  }, 4000);
}

// =====================================================================
// ADMIN SIDE
// =====================================================================
function adminRoute(parts) {
  const token = sessionStorage.getItem(ADMIN_KEY);
  if (!token) return adminLogin();
  if (parts[1]) return adminRoom(parts[1].toUpperCase(), token);
  return adminList(token);
}
function adminOut() { sessionStorage.removeItem(ADMIN_KEY); location.hash = 'admin'; route(); }

function adminLogin() {
  const err = h('p', { class: 'error', role: 'alert' });
  const pw = h('input', { id: 'pw', type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', { class: 'card stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admin/login', { password: pw.value });
      sessionStorage.setItem(ADMIN_KEY, r.token);
      route();
    } catch (e) { err.textContent = e.message; }
  } }, h('h2', null, 'Admin sign-in'), h('label', { for: 'pw' }, 'Password', pw), err, h('button', { class: 'btn', type: 'submit' }, 'Sign in'));
  mount(header(h('a', { class: 'link', href: '#' }, 'Team join page')), h('div', { class: 'wrap narrow' }, form));
  pw.focus();
}

function adminList(token) {
  const list = h('div', { class: 'stack' });
  const err = h('p', { class: 'error', role: 'alert' });
  const name = h('input', { id: 'room-name', type: 'text', maxlength: '60', placeholder: 'Optional, for example: Final match' });
  const dur = h('input', { id: 'room-min', type: 'number', min: '0', max: '240', value: '30' });
  const create = h('form', { class: 'card stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      const r = await api('POST', '/api/admin/rooms', { name: name.value, durationMin: dur.value }, token);
      location.hash = 'admin/' + r.code;
    } catch (e) { err.textContent = e.message; }
  } },
    h('h2', null, 'New quiz'),
    h('label', { for: 'room-name' }, 'Name', name),
    h('label', { for: 'room-min' }, 'Time limit in minutes (0 for no limit)', dur),
    err,
    h('button', { class: 'btn gold', type: 'submit' }, 'Create quiz and get code'));

  async function load() {
    try {
      const { rooms } = await api('GET', '/api/admin/rooms', null, token);
      list.replaceChildren(...(rooms.length ? rooms.map((r) => h('a', { class: 'card row between', href: '#admin/' + r.code, style: 'text-decoration:none;color:inherit' },
        h('div', null, h('span', { class: 'codechip' }, r.code), r.name ? '  ' + r.name : '',
          h('div', { class: 'muted' }, r.teams.length ? r.teams.map((t) => t.name).join(' vs ') : 'No teams yet')),
        h('span', { class: 'pill ' + r.status }, r.status === 'lobby' ? 'Waiting' : r.status === 'running' ? 'Running' : 'Finished'))) : [h('p', { class: 'muted' }, 'No quizzes yet. Create one above.')]));
    } catch (e) { if (e.status === 401) adminOut(); }
  }
  mount(header(h('button', { class: 'link', onclick: adminOut }, 'Sign out')),
    h('div', { class: 'wrap narrow' }, create, h('h2', { style: 'margin:28px 0 12px' }, 'Your quizzes'), list));
  load();
  every(load, 5000);
}

function adminRoom(code, token) {
  const openRounds = new Set();
  let deadline = null;
  let offset = 0;
  const left = h('span', { class: 'timer' });
  const tickLeft = () => { if (deadline) left.textContent = 'Time left ' + fmtClock(deadline - (Date.now() + offset)); };
  every(tickLeft, 1000);

  async function act(path, body, method) {
    try { await api(method || 'POST', `/api/admin/rooms/${code}${path}`, body, token); await load(); }
    catch (e) { if (e.status === 401) return adminOut(); await askConfirm('That did not work', e.message, 'OK'); }
  }

  function render(d) {
    const { room, teams, questions, rounds, total } = d;
    offset = d.serverNow - Date.now();
    deadline = room.status === 'running' ? room.deadline : null;
    left.textContent = '';
    tickLeft();

    const copy = h('button', { class: 'btn ghost small', style: 'color:#fff;border-color:#4a4f80', onclick: async (ev) => {
      try { await navigator.clipboard.writeText(room.code); ev.target.textContent = 'Copied'; } catch { ev.target.textContent = 'Copy not allowed'; }
    } }, 'Copy code');

    const top = h('div', { class: 'stage' },
      h('div', { class: 'bar' },
        h('a', { class: 'brand', href: '#admin' }, h('i'), 'All quizzes'),
        h('button', { class: 'link', onclick: adminOut }, 'Sign out')),
      h('div', { class: 'hero', style: 'padding-top:8px' },
        h('div', { class: 'row' }, h('span', { class: 'pill ' + room.status }, room.status === 'lobby' ? 'Waiting for teams' : room.status === 'running' ? 'Running' : 'Finished'), room.name ? h('span', null, room.name) : null, deadline ? left : null),
        h('div', { class: 'code-big', style: 'margin:14px 0 6px' }, room.code),
        h('p', { style: 'margin:0 0 12px' }, 'Teams open ', h('strong', null, location.origin), ' and enter this code.'),
        h('div', { class: 'row' }, copy,
          room.status === 'lobby' ? h('button', { class: 'btn gold', disabled: teams.length !== 2, onclick: () => act('/start') }, teams.length === 2 ? 'Start quiz' : `Start quiz (${teams.length} of 2 teams joined)`) : null,
          room.status === 'running' ? h('button', { class: 'btn gold', onclick: async () => { if (await askConfirm('End the quiz now?', 'Both teams will be submitted with the answers saved so far.', 'End quiz', true)) act('/end'); } }, 'End quiz now') : null,
          h('button', { class: 'btn ghost small', style: 'color:#ffb4a8;border-color:#6b3a3a', onclick: async () => { if (await askConfirm('Delete this quiz?', 'The code, teams and answers are removed for good.', 'Delete', true)) { await api('DELETE', `/api/admin/rooms/${code}`, null, token); location.hash = 'admin'; } } }, 'Delete'))));

    // scoreboard
    const finishedBoth = room.status === 'finished' && teams.length === 2;
    let verdict = null;
    if (finishedBoth) {
      const [a, b] = teams;
      verdict = a.score === b.score ? `It is a tie at ${a.score} marks each.` : `${(a.score > b.score ? a : b).name} wins, ${Math.max(a.score, b.score)} to ${Math.min(a.score, b.score)}.`;
    }
    const maxScore = Math.max(...teams.map((t) => t.score));
    const board = h('div', { class: 'board' }, [0, 1].map((i) => {
      const t = teams[i];
      if (!t) return h('div', { class: `score t${i + 1}` }, h('div', { class: 'name muted' }, 'Team ' + (i + 1)), h('div', { class: 'state' }, 'Waiting to join'));
      const win = finishedBoth && t.score === maxScore && teams[0].score !== teams[1].score;
      return h('div', { class: `score t${i + 1}` + (win ? ' win' : '') },
        win ? h('span', { class: 'badge' }, 'Winner') : null,
        h('div', { class: 'name' }, t.name),
        t.submitted
          ? h('div', { class: 'num' }, String(t.score), h('small', null, ' / ' + total))
          : h('div', { class: 'num muted' }, '–'),
        h('div', { class: 'state' }, t.submitted
          ? (t.autoSubmitted ? 'Submitted when time ran out' : 'Submitted') + ` · ${t.answered} answered`
          : room.status === 'lobby' ? 'Joined, waiting to start' : `Answering · ${t.answered} of ${total} answered`));
    }));

    // answers by round
    const byRound = rounds.map((r, ri) => {
      const rq = questions.filter((q) => q.round === ri);
      const roundScore = (t) => rq.filter((q) => t.results[q.id].correct).length;
      const summary = h('summary', null, h('span', null, `Round ${ri + 1}: ${r.name}`),
        h('span', { class: 'muted' }, teams.map((t) => t.submitted ? `${t.name} ${roundScore(t)}/${r.total}` : null).filter(Boolean).join('  ·  ')));
      const cell = (t, q) => {
        const res = t.results[q.id];
        return h('td', null, h('div', { class: 'ans' },
          res.given ? h('span', null, res.given) : h('span', { class: 'blank' }, 'No answer'),
          t.submitted
            ? h('button', { class: 'mark ' + (res.correct ? 'ok' : 'no'), title: 'Click to change this mark', onclick: () => act('/override', { teamId: t.id, questionId: q.id, correct: (!res.correct) === res.auto ? null : !res.correct }) }, res.correct ? '✓ Correct' : '✗ Wrong')
            : h('span', { class: 'mark pending' }, '…')),
          res.override !== null ? h('span', { class: 'edited' }, 'Changed by admin') : null);
      };
      const table = h('div', { class: 'tablewrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', { class: 'num' }, '#'), h('th', null, 'Question'), h('th', null, 'Correct answer'), teams.map((t) => h('th', null, t.name)))),
        h('tbody', null, rq.map((q) => h('tr', null,
          h('td', { class: 'num' }, q.number), h('td', null, q.q), h('td', { class: 'right' }, q.answer), teams.map((t) => cell(t, q)))))));
      const det = h('details', { class: 'round', open: openRounds.has(ri) }, summary, table);
      det.addEventListener('toggle', () => { if (det.open) openRounds.add(ri); else openRounds.delete(ri); });
      return det;
    });

    mount(top, h('div', { class: 'wrap' },
      room.status === 'lobby' ? h('div', { class: 'card stack' }, h('h2', null, 'Teams'), slotsFor(teams.map((t) => ({ name: t.name })))) : [
        verdict ? h('p', { class: 'verdict' }, verdict) : null,
        board,
        h('h2', { style: 'margin:28px 0 4px' }, 'Answers and marking'),
        h('p', { class: 'muted', style: 'margin:0 0 8px' }, 'Answers are marked automatically against the answer key. Click a mark to override it, for example for a correct answer spelled differently.'),
        byRound]));
  }

  async function load() {
    try { render(await api('GET', `/api/admin/rooms/${code}`, null, token)); }
    catch (e) {
      if (e.status === 401) return adminOut();
      if (e.status === 404) { location.hash = 'admin'; return; }
    }
  }
  load();
  every(load, 3000);
}
