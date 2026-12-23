'use strict';
// Quiz competition server. No dependencies: run with `node server.js`.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const GRACE_MS = 15000; // time allowed after the deadline for the auto-submit to arrive
const MAX_ANSWER_LEN = 300;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ---------- questions ----------
const quizFile = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const QUESTIONS = [];
const ROUNDS = [];
quizFile.rounds.forEach((round, ri) => {
  ROUNDS.push({ name: round.name, total: round.questions.length });
  round.questions.forEach((q) => {
    QUESTIONS.push({
      id: 'q' + (QUESTIONS.length + 1),
      number: QUESTIONS.length + 1,
      round: ri,
      roundName: round.name,
      q: q.q,
      answer: q.answer,
      accept: q.accept.map(normalizeRule),
    });
  });
});

function normalize(s) {
  return String(s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}
function normalizeRule(r) {
  const exact = r.startsWith('=');
  return { text: normalize(exact ? r.slice(1) : r), exact };
}
// A rule starting with "=" must match the whole answer. Other rules match
// when the answer is equal to them or contains them as whole words.
function isCorrect(given, question) {
  const a = normalize(given);
  if (!a) return false;
  const padded = ' ' + a + ' ';
  return question.accept.some((r) => (r.exact ? a === r.text : padded.includes(' ' + r.text + ' ')));
}

// ---------- state ----------
let state = { rooms: {} };
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(STATE_FILE)) state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
} catch (e) {
  console.error('Could not read saved state, starting empty:', e.message);
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {
      console.error('Save failed:', e.message);
    }
  }, 200);
}

const adminTokens = new Map(); // token -> expiry
const ADMIN_TTL = 12 * 3600 * 1000;

const rid = (n) => crypto.randomBytes(n).toString('hex');

function newCode() {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < 6; j++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!state.rooms[c]) return c;
  }
  throw new Error('Could not make a code');
}

function deadlineOf(room) {
  return room.durationMin > 0 && room.startedAt ? room.startedAt + room.durationMin * 60000 : null;
}

// Moves a room forward when time has run out or both teams have submitted.
function refresh(room) {
  if (room.status !== 'running') return;
  const now = Date.now();
  const deadline = deadlineOf(room);
  if (deadline && now > deadline + GRACE_MS) {
    room.teams.forEach((t) => {
      if (!t.submittedAt) { t.submittedAt = now; t.autoSubmitted = true; }
    });
  }
  if (room.teams.length === 2 && room.teams.every((t) => t.submittedAt)) {
    room.status = 'finished';
    room.finishedAt = now;
    save();
  }
}

function grade(team) {
  const results = {};
  let score = 0;
  for (const q of QUESTIONS) {
    const given = (team.answers && team.answers[q.id]) || '';
    const auto = isCorrect(given, q);
    const ov = team.overrides && typeof team.overrides[q.id] === 'boolean' ? team.overrides[q.id] : null;
    const correct = ov === null ? auto : ov;
    results[q.id] = { given, auto, override: ov, correct };
    if (correct) score++;
  }
  return { score, results };
}

function findTeam(token) {
  if (!token) return null;
  for (const room of Object.values(state.rooms)) {
    const team = room.teams.find((t) => t.token === token);
    if (team) return { room, team };
  }
  return null;
}

// ---------- http helpers ----------
function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 200000) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : '';
}
function requireAdmin(req) {
  const t = bearer(req);
  const exp = adminTokens.get(t);
  if (!exp || exp < Date.now()) throw new HttpError(401, 'Admin sign-in needed');
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function cleanAnswers(input) {
  const out = {};
  if (input && typeof input === 'object') {
    for (const q of QUESTIONS) {
      const v = input[q.id];
      if (typeof v === 'string' && v.trim()) out[q.id] = v.trim().slice(0, MAX_ANSWER_LEN);
    }
  }
  return out;
}
const answeredCount = (team) => Object.keys(team.answers || {}).length;

function roomSummary(room) {
  return {
    code: room.code,
    name: room.name,
    status: room.status,
    durationMin: room.durationMin,
    createdAt: room.createdAt,
    teams: room.teams.map((t) => ({ id: t.id, name: t.name, submitted: !!t.submittedAt })),
  };
}

function adminDetail(room) {
  const teams = room.teams.map((t) => {
    const g = grade(t);
    return {
      id: t.id,
      name: t.name,
      submitted: !!t.submittedAt,
      submittedAt: t.submittedAt || null,
      autoSubmitted: !!t.autoSubmitted,
      answered: answeredCount(t),
      score: g.score,
      results: g.results,
    };
  });
  return {
    room: { ...roomSummary(room), startedAt: room.startedAt || null, deadline: deadlineOf(room), finishedAt: room.finishedAt || null },
    teams,
    questions: QUESTIONS.map((q) => ({ id: q.id, number: q.number, round: q.round, roundName: q.roundName, q: q.q, answer: q.answer })),
    rounds: ROUNDS,
    total: QUESTIONS.length,
    serverNow: Date.now(),
  };
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  let m;

  // Team: join with a code
  if (method === 'POST' && p === '/api/join') {
    const b = await readBody(req);
    const code = String(b.code || '').trim().toUpperCase();
    const name = String(b.teamName || '').trim().replace(/\s+/g, ' ');
    const room = state.rooms[code];
    if (!room) throw new HttpError(404, 'That code was not found. Check it and try again.');
    refresh(room);
    if (name.length < 2 || name.length > 30) throw new HttpError(400, 'Team name must be 2 to 30 characters.');
    if (room.status !== 'lobby') throw new HttpError(409, 'This quiz has already started.');
    if (room.teams.length >= 2) throw new HttpError(409, 'Both teams have already joined this quiz.');
    if (room.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'The other team already uses that name. Pick a different one.');
    const team = { id: rid(4), name, token: rid(16), joinedAt: Date.now(), answers: {}, overrides: {} };
    room.teams.push(team);
    save();
    return send(res, 200, { token: team.token });
  }

  // Team: current state
  if (method === 'GET' && p === '/api/team/state') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found. Join again with the code.');
    const { room, team } = found;
    refresh(room);
    const showQuestions = room.status === 'running' && !team.submittedAt;
    return send(res, 200, {
      room: { code: room.code, name: room.name, status: room.status, durationMin: room.durationMin, startedAt: room.startedAt || null, deadline: deadlineOf(room), serverNow: Date.now() },
      team: { id: team.id, name: team.name, submitted: !!team.submittedAt },
      teams: room.teams.map((t) => ({ id: t.id, name: t.name, submitted: !!t.submittedAt })),
      questions: showQuestions ? QUESTIONS.map((q) => ({ id: q.id, number: q.number, round: q.round, roundName: q.roundName, q: q.q })) : null,
      answers: showQuestions ? team.answers : null,
      title: quizFile.title,
    });
  }

  // Team: autosave
  if (method === 'PUT' && p === '/api/team/answers') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found');
    const { room, team } = found;
    refresh(room);
    if (room.status !== 'running' || team.submittedAt) throw new HttpError(409, 'Answers are closed.');
    const b = await readBody(req);
    team.answers = cleanAnswers(b.answers);
    save();
    return send(res, 200, { ok: true, answered: answeredCount(team) });
  }

  // Team: final submit
  if (method === 'POST' && p === '/api/team/submit') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found');
    const { room, team } = found;
    refresh(room);
    if (team.submittedAt) return send(res, 200, { ok: true, already: true });
    if (room.status !== 'running') throw new HttpError(409, 'The quiz is not running.');
    const b = await readBody(req);
    if (b.answers) team.answers = cleanAnswers(b.answers);
    team.submittedAt = Date.now();
    refresh(room);
    save();
    return send(res, 200, { ok: true });
  }

  // Admin
  if (method === 'POST' && p === '/api/admin/login') {
    const b = await readBody(req);
    if (!safeEqual(b.password || '', ADMIN_PASSWORD)) {
      await new Promise((r) => setTimeout(r, 600));
      throw new HttpError(401, 'Wrong password.');
    }
    const token = rid(24);
    adminTokens.set(token, Date.now() + ADMIN_TTL);
    return send(res, 200, { token });
  }

  if (p.startsWith('/api/admin/')) {
    requireAdmin(req);

    if (method === 'GET' && p === '/api/admin/rooms') {
      Object.values(state.rooms).forEach(refresh);
      const list = Object.values(state.rooms).sort((a, b) => b.createdAt - a.createdAt).map(roomSummary);
      return send(res, 200, { rooms: list });
    }
    if (method === 'POST' && p === '/api/admin/rooms') {
      const b = await readBody(req);
      const dur = Math.max(0, Math.min(240, Math.round(Number(b.durationMin) || 0)));
      const code = newCode();
      const room = { code, name: String(b.name || '').trim().slice(0, 60), status: 'lobby', durationMin: dur, createdAt: Date.now(), teams: [] };
      state.rooms[code] = room;
      save();
      return send(res, 200, { code });
    }
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})(?:\/(start|end|override))?$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Quiz not found');
      refresh(room);
      const action = m[2];
      if (method === 'GET' && !action) return send(res, 200, adminDetail(room));
      if (method === 'DELETE' && !action) {
        delete state.rooms[room.code];
        save();
        return send(res, 200, { ok: true });
      }
      if (method === 'POST' && action === 'start') {
        if (room.status !== 'lobby') throw new HttpError(409, 'Already started.');
        if (room.teams.length !== 2) throw new HttpError(409, 'Wait until both teams have joined.');
        room.status = 'running';
        room.startedAt = Date.now();
        save();
        return send(res, 200, { ok: true });
      }
      if (method === 'POST' && action === 'end') {
        if (room.status !== 'running') throw new HttpError(409, 'The quiz is not running.');
        const now = Date.now();
        room.teams.forEach((t) => { if (!t.submittedAt) { t.submittedAt = now; t.autoSubmitted = true; } });
        room.status = 'finished';
        room.finishedAt = now;
        save();
        return send(res, 200, { ok: true });
      }
      if (method === 'POST' && action === 'override') {
        const b = await readBody(req);
        const team = room.teams.find((t) => t.id === b.teamId);
        if (!team || !QUESTIONS.some((q) => q.id === b.questionId)) throw new HttpError(400, 'Unknown team or question');
        if (!team.overrides) team.overrides = {};
        if (typeof b.correct === 'boolean') team.overrides[b.questionId] = b.correct;
        else delete team.overrides[b.questionId];
        save();
        return send(res, 200, { ok: true });
      }
    }
  }
  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Something went wrong on the server.' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Quiz competition running on http://localhost:${PORT}`);
    if (ADMIN_PASSWORD === 'admin123') console.log('Admin password is the default "admin123". Set ADMIN_PASSWORD to change it.');
  });
}
module.exports = { server, isCorrect, QUESTIONS };
