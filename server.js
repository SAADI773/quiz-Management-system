'use strict';
// QuizArena server — live admin-paced 7s MCQ quiz with hidden admin route,
// email/password admin auth, SSE real-time sync, and Supabase Postgres persistence.
// Zero dependencies: run with `node server.js`.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- zero-dependency .env loader ----------
(function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch (e) {
    console.error('Could not load .env:', e.message);
  }
})();

const supabase = require('./supabase');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '');
const ADMIN_ROUTE = String(process.env.ADMIN_ROUTE || 'saad-console-94k7').trim().replace(/^\/+|\/+$/g, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ANSWER_GRACE_MS = 1200;
const MAX_ANSWER_LEN = 300;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ---------- default question bank ----------
const quizFile = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
const DEFAULT_QUESTION_TIME_SEC = Number(quizFile.defaultQuestionTimeSec) || 7;
const QUESTIONS = [];
const ROUNDS = [];

quizFile.rounds.forEach((round, ri) => {
  ROUNDS.push({
    index: ri,
    name: round.name,
    description: round.description || '',
    total: round.questions.length,
  });
  round.questions.forEach((q) => {
    const options = Array.isArray(q.options) && q.options.length === 4 ? q.options.map(String) : null;
    const correctIndex = options && Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < 4 ? q.correctIndex : 0;
    QUESTIONS.push({
      id: 'q' + (QUESTIONS.length + 1),
      number: QUESTIONS.length + 1,
      round: ri,
      roundName: round.name,
      q: q.q,
      answer: options ? options[correctIndex] : q.answer,
      accept: Array.isArray(q.accept) ? q.accept.map(normalizeRule) : [normalizeRule(q.answer)],
      options,
      correctIndex,
      isCustom: false,
    });
  });
});

function cloneQuestionForRoom(q, number) {
  return {
    id: q.id,
    number,
    round: q.round || 0,
    roundName: q.roundName || 'Admin Questions',
    q: q.q,
    answer: q.options ? q.options[q.correctIndex] : q.answer,
    options: q.options ? [...q.options] : null,
    correctIndex: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
    isCustom: !!q.isCustom,
  };
}

function roomQuestions(room) {
  return Array.isArray(room.questions) && room.questions.length ? room.questions : QUESTIONS;
}

function renumberQuestions(room) {
  if (!Array.isArray(room.questions)) return;
  room.questions.forEach((q, i) => { q.number = i + 1; });
}

function roundsFor(qs) {
  const map = new Map();
  qs.forEach((q) => {
    const key = q.roundName || 'Admin Questions';
    if (!map.has(key)) map.set(key, { name: key, total: 0 });
    map.get(key).total++;
  });
  return Array.from(map.values());
}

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
  const s = String(r || '');
  const exact = s.startsWith('=');
  return { text: normalize(exact ? s.slice(1) : s), exact };
}
function isCorrectLegacy(given, question) {
  const a = normalize(given);
  if (!a) return false;
  const rules = Array.isArray(question.accept) ? question.accept : [normalizeRule(question.answer)];
  const padded = ' ' + a + ' ';
  return rules.some((r) => {
    const rule = typeof r === 'string' ? normalizeRule(r) : r;
    return rule.exact ? a === rule.text : padded.includes(' ' + rule.text + ' ');
  });
}

const DEFAULT_EVENT_START = String(process.env.EVENT_START_AT || '2026-12-28T10:00:00+05:00').trim();
const CODE_EXPIRY_MS = 60 * 1000; // 1 minute to register pre-registered team code

// ---------- state (local JSON + Supabase sync) ----------
let state = { rooms: {}, registrations: [], eventConfig: { startAt: DEFAULT_EVENT_START, forceUnlock: false } };
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(STATE_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state.rooms = parsed.rooms || {};
    state.registrations = Array.isArray(parsed.registrations) ? parsed.registrations : [];
    state.eventConfig = parsed.eventConfig && parsed.eventConfig.startAt
      ? { startAt: parsed.eventConfig.startAt, forceUnlock: !!parsed.eventConfig.forceUnlock }
      : { startAt: DEFAULT_EVENT_START, forceUnlock: false };
  }
} catch (e) {
  console.error('Could not read saved state, starting empty:', e.message);
}

function getEventStatus() {
  const startAt = (state.eventConfig && state.eventConfig.startAt) || DEFAULT_EVENT_START;
  const startMs = Date.parse(startAt);
  const forceUnlock = !!(state.eventConfig && state.eventConfig.forceUnlock);
  const now = Date.now();
  const unlocked = forceUnlock || (Number.isFinite(startMs) && now >= startMs);
  return {
    startAt,
    startMs: Number.isFinite(startMs) ? startMs : null,
    forceUnlock,
    unlocked,
    serverNow: now,
  };
}

let supabaseLastStatus = null;
let saveTimer = null;
const dirtyRooms = new Set();

function persistLocal() {
  try {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_FILE);
  } catch (e) {
    console.error('Local save failed:', e.message);
  }
}

function save(roomCode) {
  if (roomCode) dirtyRooms.add(roomCode);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    persistLocal();
    if (supabase.configured && dirtyRooms.size) {
      const codes = Array.from(dirtyRooms);
      dirtyRooms.clear();
      for (const code of codes) {
        const room = state.rooms[code];
        if (!room) continue;
        try {
          await supabase.syncRoomToSupabase(room);
        } catch (e) {
          console.error(`Supabase sync failed for ${code}:`, e.message);
        }
      }
    }
  }, 180);
}

async function initSupabase() {
  supabaseLastStatus = await supabase.checkConnection();
  if (supabaseLastStatus.connected) {
    try {
      const remote = await supabase.loadStateFromSupabase();
      if (remote && remote.rooms && Object.keys(remote.rooms).length) {
        // Merge remote rooms into state (remote wins on conflict)
        state.rooms = { ...state.rooms, ...remote.rooms };
        persistLocal();
        Object.values(state.rooms).forEach((room) => {
          if (room.status === 'running' && room.questionPhase === 'active') scheduleLockTimer(room);
        });
      }
      if (remote && Array.isArray(remote.registrations) && remote.registrations.length) {
        state.registrations = remote.registrations;
      }
      if (remote && remote.eventConfig && remote.eventConfig.startAt) {
        state.eventConfig = { startAt: remote.eventConfig.startAt, forceUnlock: !!remote.eventConfig.forceUnlock };
      }
      persistLocal();
      console.log(`Supabase connected (${Object.keys(state.rooms).length} rooms loaded).`);
    } catch (e) {
      console.error('Supabase initial load failed:', e.message);
    }
  } else if (supabase.configured) {
    console.log('Supabase configured but unavailable (using local JSON fallback):', supabaseLastStatus.message);
  } else {
    console.log('Supabase not configured yet — using local data/state.json. Fill .env to connect.');
  }
}

// ---------- real-time SSE broadcast & auto-lock timers ----------
const sseClients = new Map();
const lockTimers = new Map();

function broadcast(code, type = 'update') {
  const set = sseClients.get(code);
  if (!set || !set.size) return;
  const payload = `data: ${JSON.stringify({ type, ts: Date.now() })}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch { set.delete(res); }
  }
}

function addSseClient(code, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
  if (!sseClients.has(code)) sseClients.set(code, new Set());
  sseClients.get(code).add(res);
  const keepAlive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
  }, 20000);
  res.on('close', () => {
    clearInterval(keepAlive);
    const set = sseClients.get(code);
    if (set) {
      set.delete(res);
      if (!set.size) sseClients.delete(code);
    }
  });
}

function clearLockTimer(code) {
  const t = lockTimers.get(code);
  if (t) { clearTimeout(t); lockTimers.delete(code); }
}

function scheduleLockTimer(room) {
  clearLockTimer(room.code);
  if (room.status !== 'running' || room.questionPhase !== 'active' || !room.questionDeadline) return;
  const delay = Math.max(50, room.questionDeadline - Date.now() + 80);
  const timer = setTimeout(() => {
    lockTimers.delete(room.code);
    if (refresh(room)) broadcast(room.code, 'locked');
  }, delay);
  lockTimers.set(room.code, timer);
}

Object.values(state.rooms).forEach((room) => {
  if (room.status === 'running' && room.questionPhase === 'active') scheduleLockTimer(room);
});

const adminTokens = new Map(); // token -> { exp, email }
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

function getQuestionTimeMs(room) {
  const sec = Number(room.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC;
  return Math.max(3, Math.min(60, sec)) * 1000;
}

function currentQuestion(room) {
  const qs = roomQuestions(room);
  const idx = Number(room.currentIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= qs.length) return null;
  return qs[idx];
}

function launchQuestion(room, index, options = {}) {
  const qs = roomQuestions(room);
  if (!qs.length) throw new HttpError(400, 'Add at least one question before starting.');
  const idx = Math.max(0, Math.min(qs.length - 1, index));
  const now = Date.now();
  room.status = 'running';
  room.currentIndex = idx;
  room.questionStartedAt = now;
  room.questionDeadline = now + getQuestionTimeMs(room);
  room.questionPhase = 'active';
  room.lockedAt = null;
  if (options.clearAnswers) {
    const qid = qs[idx].id;
    room.teams.forEach((t) => {
      if (t.answers) delete t.answers[qid];
      if (t.overrides) delete t.overrides[qid];
    });
  }
  save(room.code);
  scheduleLockTimer(room);
  broadcast(room.code, 'question');
}

function refresh(room) {
  if (room.status !== 'running') return false;
  if (typeof room.currentIndex !== 'number') return false;
  const qs = roomQuestions(room);
  if (!qs.length || room.currentIndex < 0) return false;
  if (room.questionPhase !== 'active') return false;

  const cur = currentQuestion(room);
  const now = Date.now();
  const bothAnswered = cur && room.teams.length >= 2 && room.teams.every((t) => t.answers && t.answers[cur.id] !== undefined);
  const expired = room.questionDeadline && now >= room.questionDeadline;

  if (bothAnswered || expired) {
    room.questionPhase = 'review';
    room.lockedAt = now;
    clearLockTimer(room.code);
    save(room.code);
    return true;
  }
  return false;
}

function grade(room, team) {
  const qs = roomQuestions(room);
  const results = {};
  let score = 0;
  let answered = 0;
  let totalResponseMs = 0;
  let correctResponseMs = 0;

  for (const q of qs) {
    const raw = team.answers ? team.answers[q.id] : undefined;
    let given = '';
    let optionIndex = null;
    let responseMs = null;
    let auto = false;

    if (raw && typeof raw === 'object' && Number.isInteger(raw.optionIndex)) {
      optionIndex = raw.optionIndex;
      given = (q.options && q.options[optionIndex]) ? q.options[optionIndex] : String(raw.text || '');
      responseMs = typeof raw.responseMs === 'number' ? raw.responseMs : null;
      auto = optionIndex === q.correctIndex;
      answered++;
      if (responseMs !== null) totalResponseMs += responseMs;
    } else if (typeof raw === 'string' && raw.trim()) {
      given = raw.trim();
      auto = isCorrectLegacy(given, q);
      answered++;
    }

    const ov = team.overrides && typeof team.overrides[q.id] === 'boolean' ? team.overrides[q.id] : null;
    const correct = ov === null ? auto : ov;
    results[q.id] = { given, optionIndex, responseMs, auto, override: ov, correct };
    if (correct) {
      score++;
      if (responseMs !== null) correctResponseMs += responseMs;
    }
  }
  return { score, answered, totalResponseMs, correctResponseMs, results };
}

function sanitizeRoomMeta(room) {
  const qs = roomQuestions(room);
  return {
    code: room.code,
    name: room.name,
    status: room.status,
    questionTimeSec: Number(room.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC,
    totalQuestions: qs.length,
    currentIndex: typeof room.currentIndex === 'number' ? room.currentIndex : -1,
    questionPhase: room.questionPhase || 'idle',
    questionStartedAt: room.questionStartedAt || null,
    questionDeadline: room.questionDeadline || null,
    createdAt: room.createdAt,
    startedAt: room.startedAt || null,
    finishedAt: room.finishedAt || null,
    expectedTeams: Array.isArray(room.expectedTeams) ? room.expectedTeams : [],
    codeExpiresAt: room.codeExpiresAt || null,
    serverNow: Date.now(),
  };
}

function teamStatePayload(room, team) {
  const cur = room.status === 'running' ? currentQuestion(room) : null;
  const isReview = room.questionPhase === 'review';
  const myRaw = cur && team.answers ? team.answers[cur.id] : undefined;
  const myPicked = myRaw && typeof myRaw === 'object' ? myRaw.optionIndex : null;
  const myResponseMs = myRaw && typeof myRaw === 'object' ? myRaw.responseMs : null;

  const teamStats = room.teams.map((t) => {
    const g = grade(room, t);
    const curAns = cur && t.answers ? t.answers[cur.id] : undefined;
    return {
      id: t.id,
      name: t.name,
      answeredCurrent: curAns !== undefined,
      score: g.score,
      answered: g.answered,
      correctResponseMs: g.correctResponseMs,
      pickedCurrent: (isReview && curAns && typeof curAns === 'object') ? curAns.optionIndex : null,
      responseMsCurrent: (curAns && typeof curAns === 'object') ? curAns.responseMs : null,
      correctCurrent: (isReview && curAns && typeof curAns === 'object') ? (curAns.optionIndex === cur.correctIndex) : null,
    };
  });

  const currentQ = cur ? {
    id: cur.id,
    number: cur.number,
    roundName: cur.roundName || 'Admin Questions',
    q: cur.q,
    options: cur.options || [cur.answer, '—', '—', '—'],
    correctIndex: isReview ? cur.correctIndex : null,
    myOptionIndex: myPicked,
    myResponseMs,
    myCorrect: isReview && myPicked !== null ? (myPicked === cur.correctIndex) : null,
  } : null;

  return {
    room: sanitizeRoomMeta(room),
    team: { id: team.id, name: team.name },
    teams: teamStats,
    currentQuestion: currentQ,
    title: quizFile.title,
  };
}

function adminDetail(room) {
  const qs = roomQuestions(room);
  const cur = room.status === 'running' ? currentQuestion(room) : null;
  const teams = room.teams.map((t) => {
    const g = grade(room, t);
    const curAns = cur && t.answers ? t.answers[cur.id] : undefined;
    return {
      id: t.id,
      name: t.name,
      answered: g.answered,
      score: g.score,
      correctResponseMs: g.correctResponseMs,
      answeredCurrent: curAns !== undefined,
      pickedCurrent: (curAns && typeof curAns === 'object') ? curAns.optionIndex : null,
      responseMsCurrent: (curAns && typeof curAns === 'object') ? curAns.responseMs : null,
      results: g.results,
    };
  });
  return {
    room: sanitizeRoomMeta(room),
    teams,
    questions: qs.map((q) => ({
      id: q.id,
      number: q.number,
      roundName: q.roundName || 'Admin Questions',
      q: q.q,
      options: q.options || null,
      correctIndex: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
      answer: q.options ? q.options[q.correctIndex] : q.answer,
      isCustom: !!q.isCustom,
    })),
    rounds: roundsFor(qs),
    total: qs.length,
    serverNow: Date.now(),
  };
}

function roomSummary(room) {
  const qs = roomQuestions(room);
  return {
    code: room.code,
    name: room.name,
    status: room.status,
    questionTimeSec: Number(room.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC,
    totalQuestions: qs.length,
    currentIndex: typeof room.currentIndex === 'number' ? room.currentIndex : -1,
    createdAt: room.createdAt,
    expectedTeams: Array.isArray(room.expectedTeams) ? room.expectedTeams : [],
    codeExpiresAt: room.codeExpiresAt || null,
    teams: room.teams.map((t) => ({ id: t.id, name: t.name })),
  };
}

// ---------- helpers ----------
function findTeam(token) {
  if (!token) return null;
  for (const room of Object.values(state.rooms)) {
    const team = room.teams.find((t) => t.token === token);
    if (team) return { room, team };
  }
  return null;
}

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
function getAdminSession(t) {
  const s = adminTokens.get(t);
  if (!s || s.exp < Date.now()) return null;
  return s;
}
function requireAdmin(req) {
  const s = getAdminSession(bearer(req));
  if (!s) throw new HttpError(401, 'Admin sign-in needed');
  return s;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function validateMcq(b) {
  const qText = String(b.q || '').trim().slice(0, 300);
  if (qText.length < 4) throw new HttpError(400, 'Enter a question (at least 4 characters).');
  const rawOpts = Array.isArray(b.options) ? b.options : [];
  if (rawOpts.length !== 4) throw new HttpError(400, 'Provide exactly 4 answer options.');
  const options = rawOpts.map((o) => String(o || '').trim().slice(0, MAX_ANSWER_LEN));
  if (options.some((o) => !o)) throw new HttpError(400, 'All 4 options must be filled in.');
  const correctIndex = Number(b.correctIndex);
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
    throw new HttpError(400, 'Select which option (A, B, C, or D) is correct.');
  }
  const roundName = String(b.roundName || 'Admin Questions').trim().slice(0, 60) || 'Admin Questions';
  return { q: qText, options, correctIndex, answer: options[correctIndex], roundName };
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  let m;

  // Lightweight health check for Render / Railway
  if (method === 'GET' && p === '/api/health') {
    return send(res, 200, {
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      database: supabase.configured
        ? (supabaseLastStatus && supabaseLastStatus.connected ? 'supabase' : 'local-fallback')
        : 'local-json',
    });
  }

  // Public info for landing page (NO admin routes or secrets exposed!)
  if (method === 'GET' && p === '/api/info') {
    const ev = getEventStatus();
    return send(res, 200, {
      title: quizFile.title,
      defaultQuestionTimeSec: DEFAULT_QUESTION_TIME_SEC,
      totalQuestions: QUESTIONS.length,
      rounds: ROUNDS,
      event: ev,
      pendingRequestsCount: (state.registrations || []).filter((r) => r.status === 'pending').length,
    });
  }

  // Public: user submits a request to register a team for the event
  if (method === 'POST' && p === '/api/register-request') {
    const b = await readBody(req);
    const teamName = String(b.teamName || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    const captainName = String(b.captainName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const contact = String(b.contact || '').trim().slice(0, 60);
    const note = String(b.note || '').trim().slice(0, 200);
    if (teamName.length < 2) throw new HttpError(400, 'Team name must be at least 2 characters.');
    if (captainName.length < 2) throw new HttpError(400, 'Captain name must be at least 2 characters.');
    if (contact.length < 5) throw new HttpError(400, 'Enter a valid email or WhatsApp/phone number.');
    if (!Array.isArray(state.registrations)) state.registrations = [];
    const dup = state.registrations.find(
      (r) => r.status !== 'rejected' && r.teamName.toLowerCase() === teamName.toLowerCase()
    );
    if (dup) throw new HttpError(409, 'A registration request with that team name already exists.');
    const reg = {
      id: 'reg_' + rid(5),
      teamName,
      captainName,
      contact,
      note,
      status: 'pending',
      createdAt: Date.now(),
    };
    state.registrations.unshift(reg);
    save();
    if (supabase.configured) {
      supabase.syncRegistrationToSupabase(reg).catch((e) => console.error('Supabase reg sync failed:', e.message));
    }
    return send(res, 201, { ok: true, registration: { id: reg.id, teamName: reg.teamName, status: reg.status, createdAt: reg.createdAt } });
  }

  // Real-time Server-Sent Events stream
  if (method === 'GET' && p === '/api/events') {
    const role = url.searchParams.get('role');
    const token = url.searchParams.get('token') || '';
    if (role === 'team') {
      const found = findTeam(token);
      if (!found) throw new HttpError(401, 'Team not found');
      return addSseClient(found.room.code, res);
    }
    if (role === 'admin') {
      const code = String(url.searchParams.get('code') || '').toUpperCase();
      if (!getAdminSession(token) || !state.rooms[code]) throw new HttpError(401, 'Unauthorized');
      return addSseClient(code, res);
    }
    throw new HttpError(400, 'Invalid stream role');
  }

  // Team: join with passcode & name (enforces 1-min expiry & pre-registered names when set)
  if (method === 'POST' && p === '/api/join') {
    const b = await readBody(req);
    const code = String(b.code || '').trim().toUpperCase();
    const name = String(b.teamName || '').trim().replace(/\s+/g, ' ');
    const room = state.rooms[code];
    if (!room) throw new HttpError(404, 'Passcode not found. Check the 6-character code and try again.');
    refresh(room);
    if (name.length < 2 || name.length > 30) throw new HttpError(400, 'Team name must be 2 to 30 characters.');
    if (room.status !== 'lobby') throw new HttpError(409, 'This quiz has already started.');
    if (room.teams.length >= 2) throw new HttpError(409, 'Both teams have already joined this quiz.');
    if (room.codeExpiresAt && Date.now() > room.codeExpiresAt) {
      throw new HttpError(410, 'This passcode expired (1-minute window ended). Ask the admin to generate a new code.');
    }
    if (Array.isArray(room.expectedTeams) && room.expectedTeams.length === 2) {
      const matched = room.expectedTeams.find((n) => n.toLowerCase() === name.toLowerCase());
      if (!matched) {
        throw new HttpError(403, 'This passcode is reserved for pre-registered teams. Enter your exact registered team name.');
      }
    }
    if (room.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'This team has already registered with this code.');
    }
    const team = { id: rid(4), name, token: rid(16), joinedAt: Date.now(), answers: {}, overrides: {} };
    room.teams.push(team);
    // Once both teams register in time, clear the 1-min expiry deadline
    if (room.teams.length >= 2) room.codeExpiresAt = null;
    save(room.code);
    broadcast(room.code, 'team_joined');
    return send(res, 200, { token: team.token, code: room.code });
  }

  // Team: current state
  if (method === 'GET' && p === '/api/team/state') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found. Join again with the passcode.');
    const { room, team } = found;
    if (refresh(room)) broadcast(room.code, 'locked');
    return send(res, 200, teamStatePayload(room, team));
  }

  // Team: lock in an MCQ answer for the active question
  if (method === 'POST' && p === '/api/team/answer') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found.');
    const { room, team } = found;
    refresh(room);
    if (room.status !== 'running') throw new HttpError(409, 'The quiz is not running.');
    const cur = currentQuestion(room);
    if (!cur) throw new HttpError(409, 'No active question.');
    const b = await readBody(req);
    if (b.questionId !== cur.id) throw new HttpError(409, 'Question has changed.');
    const optionIndex = Number(b.optionIndex);
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex > 3) {
      throw new HttpError(400, 'Select a valid option (A–D).');
    }
    const now = Date.now();
    if (room.questionPhase !== 'active' || (room.questionDeadline && now > room.questionDeadline + ANSWER_GRACE_MS)) {
      throw new HttpError(409, "Time's up! This question is locked.");
    }
    if (!team.answers) team.answers = {};
    if (team.answers[cur.id] !== undefined) {
      return send(res, 200, { ok: true, already: true, state: teamStatePayload(room, team) });
    }
    const limitMs = getQuestionTimeMs(room);
    const responseMs = Math.max(0, Math.min(limitMs, now - (room.questionStartedAt || now)));
    team.answers[cur.id] = {
      optionIndex,
      text: cur.options ? cur.options[optionIndex] : '',
      answeredAt: now,
      responseMs,
    };
    const justLocked = refresh(room);
    save(room.code);
    broadcast(room.code, justLocked ? 'locked' : 'answered');
    return send(res, 200, { ok: true, state: teamStatePayload(room, team) });
  }

  // Admin: email + password login (optional Supabase Auth when SUPABASE_USE_AUTH=true)
  if (method === 'POST' && p === '/api/admin/login') {
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    const password = String(b.password || '');

    if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
      throw new HttpError(500, 'Admin credentials are not configured in .env (set ADMIN_EMAIL and ADMIN_PASSWORD).');
    }

    let ok = false;
    if (supabase.configured && supabase.useAuth) {
      const authRes = await supabase.verifyAdminAuth(email, password);
      ok = !!(authRes && authRes.ok && safeEqual(email, ADMIN_EMAIL));
    } else {
      const emailMatch = safeEqual(email, ADMIN_EMAIL);
      const pwMatch = safeEqual(password, ADMIN_PASSWORD);
      ok = emailMatch && pwMatch;
    }

    if (!ok) {
      await new Promise((r) => setTimeout(r, 500));
      throw new HttpError(401, 'Invalid admin email or password.');
    }

    const token = rid(24);
    adminTokens.set(token, { exp: Date.now() + ADMIN_TTL, email });
    return send(res, 200, { token, email });
  }

  // Admin: authenticated routes
  if (p.startsWith('/api/admin/')) {
    const session = requireAdmin(req);

    // Supabase status & manual full sync
    if (method === 'GET' && p === '/api/admin/supabase/status') {
      supabaseLastStatus = await supabase.checkConnection();
      return send(res, 200, { ...supabaseLastStatus, adminEmail: session.email });
    }
    if (method === 'POST' && p === '/api/admin/supabase/sync') {
      if (!supabase.configured) throw new HttpError(400, 'Supabase is not configured in .env.');
      const count = await supabase.syncAllRooms(state.rooms, state.registrations, state.eventConfig);
      supabaseLastStatus = await supabase.checkConnection();
      return send(res, 200, { ok: true, syncedRooms: count, status: supabaseLastStatus });
    }

    // Admin: Event countdown / blur-lock controls
    if (method === 'GET' && p === '/api/admin/event') {
      return send(res, 200, getEventStatus());
    }
    if (method === 'POST' && p === '/api/admin/event') {
      const b = await readBody(req);
      if (!state.eventConfig) state.eventConfig = { startAt: DEFAULT_EVENT_START, forceUnlock: false };
      if (typeof b.forceUnlock === 'boolean') state.eventConfig.forceUnlock = b.forceUnlock;
      if (typeof b.startAt === 'string' && b.startAt.trim()) {
        const parsed = Date.parse(b.startAt.trim());
        if (!Number.isFinite(parsed)) throw new HttpError(400, 'Invalid event start date/time.');
        state.eventConfig.startAt = b.startAt.trim();
      }
      save();
      if (supabase.configured) {
        supabase.syncEventSettingToSupabase(state.eventConfig).catch((e) => console.error('Supabase event sync failed:', e.message));
      }
      return send(res, 200, getEventStatus());
    }

    // Admin: User team registration requests management
    if (method === 'GET' && p === '/api/admin/registrations') {
      return send(res, 200, { registrations: state.registrations || [] });
    }
    if ((m = p.match(/^\/api\/admin\/registrations\/([a-zA-Z0-9_-]+)(?:\/(status))?$/))) {
      const id = m[1];
      const action = m[2];
      const idx = (state.registrations || []).findIndex((r) => r.id === id);
      if (idx === -1) throw new HttpError(404, 'Registration request not found.');
      if (method === 'POST' && action === 'status') {
        const b = await readBody(req);
        if (!['pending', 'approved', 'rejected'].includes(b.status)) throw new HttpError(400, 'Invalid status.');
        state.registrations[idx].status = b.status;
        save();
        if (supabase.configured) {
          supabase.syncRegistrationToSupabase(state.registrations[idx]).catch((e) => console.error('Supabase reg sync failed:', e.message));
        }
        return send(res, 200, { ok: true, registration: state.registrations[idx] });
      }
      if (method === 'DELETE' && !action) {
        state.registrations.splice(idx, 1);
        save();
        if (supabase.configured) {
          supabase.deleteRegistrationFromSupabase(id).catch((e) => console.error('Supabase reg delete failed:', e.message));
        }
        return send(res, 200, { ok: true });
      }
    }

    if (method === 'GET' && p === '/api/admin/rooms') {
      Object.values(state.rooms).forEach(refresh);
      const list = Object.values(state.rooms).sort((a, b) => b.createdAt - a.createdAt).map(roomSummary);
      return send(res, 200, { rooms: list, adminEmail: session.email });
    }

    if (method === 'POST' && p === '/api/admin/rooms') {
      const b = await readBody(req);
      const qSec = Math.max(3, Math.min(60, Math.round(Number(b.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC)));
      const mode = b.mode === 'custom' ? 'custom' : (b.mode === 'rounds' ? 'rounds' : 'default');
      let roomQs = [];
      if (mode === 'default') {
        roomQs = QUESTIONS.map((q, i) => cloneQuestionForRoom(q, i + 1));
      } else if (mode === 'rounds' && Array.isArray(b.selectedRounds) && b.selectedRounds.length) {
        const chosen = new Set(b.selectedRounds.map(Number));
        roomQs = QUESTIONS.filter((q) => chosen.has(q.round)).map((q, i) => cloneQuestionForRoom(q, i + 1));
      } else if (mode === 'custom') {
        roomQs = [];
      } else {
        roomQs = QUESTIONS.map((q, i) => cloneQuestionForRoom(q, i + 1));
      }

      const t1 = String(b.team1Name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
      const t2 = String(b.team2Name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
      let expectedTeams = [];
      let codeExpiresAt = null;
      if (t1 || t2) {
        if (t1.length < 2 || t2.length < 2) throw new HttpError(400, 'Enter both Team 1 and Team 2 names (at least 2 characters each).');
        if (t1.toLowerCase() === t2.toLowerCase()) throw new HttpError(400, 'Team 1 and Team 2 must have different names.');
        expectedTeams = [t1, t2];
        codeExpiresAt = Date.now() + CODE_EXPIRY_MS;
      }

      const code = newCode();
      const room = {
        code,
        name: String(b.name || '').trim().slice(0, 60),
        status: 'lobby',
        questionTimeSec: qSec,
        currentIndex: -1,
        questionPhase: 'idle',
        questionStartedAt: null,
        questionDeadline: null,
        expectedTeams,
        codeExpiresAt,
        questions: roomQs,
        createdAt: Date.now(),
        teams: [],
      };
      state.rooms[code] = room;
      save(code);
      return send(res, 200, { code, expectedTeams, codeExpiresAt, serverNow: Date.now() });
    }

    // Question CRUD inside a room
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/questions(?:\/([a-zA-Z0-9_-]+))?$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Quiz not found');
      if (!Array.isArray(room.questions)) {
        room.questions = QUESTIONS.map((q, i) => cloneQuestionForRoom(q, i + 1));
      }
      const qid = m[2];

      if (method === 'POST' && !qid) {
        const b = await readBody(req);
        const valid = validateMcq(b);
        const newQ = {
          id: 'cq_' + rid(4),
          number: room.questions.length + 1,
          round: 99,
          roundName: valid.roundName,
          q: valid.q,
          options: valid.options,
          correctIndex: valid.correctIndex,
          answer: valid.answer,
          isCustom: true,
        };
        room.questions.push(newQ);
        renumberQuestions(room);
        save(room.code);
        broadcast(room.code, 'questions_updated');
        return send(res, 200, { ok: true, question: newQ });
      }

      if (method === 'PUT' && qid) {
        const idx = room.questions.findIndex((q) => q.id === qid);
        if (idx === -1) throw new HttpError(404, 'Question not found');
        const b = await readBody(req);
        const valid = validateMcq(b);
        room.questions[idx] = {
          ...room.questions[idx],
          q: valid.q,
          options: valid.options,
          correctIndex: valid.correctIndex,
          answer: valid.answer,
          roundName: valid.roundName,
          isCustom: true,
        };
        save(room.code);
        broadcast(room.code, 'questions_updated');
        return send(res, 200, { ok: true });
      }

      if (method === 'DELETE' && qid) {
        const idx = room.questions.findIndex((q) => q.id === qid);
        if (idx === -1) throw new HttpError(404, 'Question not found');
        if (room.status === 'running' && idx === room.currentIndex) {
          throw new HttpError(409, 'Move to another question before deleting the active one.');
        }
        room.questions.splice(idx, 1);
        renumberQuestions(room);
        if (room.status === 'running' && idx < room.currentIndex) room.currentIndex--;
        save(room.code);
        broadcast(room.code, 'questions_updated');
        return send(res, 200, { ok: true });
      }
    }

    // Room control endpoints
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})(?:\/(start|next|prev|jump|reveal|restart-timer|end|override|regenerate-code))?$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Quiz not found');
      if (refresh(room)) broadcast(room.code, 'locked');
      const action = m[2];

      if (method === 'GET' && !action) return send(res, 200, adminDetail(room));

      if (method === 'POST' && action === 'regenerate-code') {
        if (room.status !== 'lobby') throw new HttpError(409, 'Can only regenerate passcode while in lobby.');
        const newC = newCode();
        const oldC = room.code;
        room.code = newC;
        room.codeExpiresAt = Date.now() + CODE_EXPIRY_MS;
        delete state.rooms[oldC];
        state.rooms[newC] = room;
        dirtyRooms.delete(oldC);
        save(newC);
        if (supabase.configured) {
          supabase.deleteRoomFromSupabase(oldC).catch(() => {});
        }
        return send(res, 200, { ok: true, code: newC, codeExpiresAt: room.codeExpiresAt, serverNow: Date.now() });
      }

      if (method === 'DELETE' && !action) {
        clearLockTimer(room.code);
        delete state.rooms[room.code];
        dirtyRooms.delete(room.code);
        persistLocal();
        if (supabase.configured) {
          supabase.deleteRoomFromSupabase(room.code).catch((e) => console.error('Supabase delete failed:', e.message));
        }
        broadcast(room.code, 'deleted');
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'start') {
        if (room.status !== 'lobby') throw new HttpError(409, 'Quiz already started.');
        if (room.teams.length !== 2) throw new HttpError(409, 'Wait until both teams have joined.');
        if (!roomQuestions(room).length) throw new HttpError(400, 'Add at least one question before starting.');
        room.startedAt = Date.now();
        launchQuestion(room, 0);
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'next') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        const qs = roomQuestions(room);
        if (room.currentIndex + 1 >= qs.length) {
          room.status = 'finished';
          room.questionPhase = 'review';
          room.finishedAt = Date.now();
          clearLockTimer(room.code);
          save(room.code);
          broadcast(room.code, 'finished');
          return send(res, 200, { ok: true, finished: true });
        }
        launchQuestion(room, room.currentIndex + 1);
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'prev') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        if (room.currentIndex <= 0) throw new HttpError(409, 'Already on the first question.');
        room.currentIndex--;
        room.questionPhase = 'review';
        room.questionDeadline = null;
        clearLockTimer(room.code);
        save(room.code);
        broadcast(room.code, 'question');
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'jump') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        const b = await readBody(req);
        const idx = Number(b.index);
        const qs = roomQuestions(room);
        if (!Number.isInteger(idx) || idx < 0 || idx >= qs.length) throw new HttpError(400, 'Invalid question number.');
        launchQuestion(room, idx);
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'reveal') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        room.questionPhase = 'review';
        room.lockedAt = Date.now();
        clearLockTimer(room.code);
        save(room.code);
        broadcast(room.code, 'locked');
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'restart-timer') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        const b = await readBody(req);
        launchQuestion(room, room.currentIndex, { clearAnswers: !!b.clearAnswers });
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'end') {
        if (room.status !== 'running') throw new HttpError(409, 'Quiz is not running.');
        room.status = 'finished';
        room.questionPhase = 'review';
        room.finishedAt = Date.now();
        clearLockTimer(room.code);
        save(room.code);
        broadcast(room.code, 'finished');
        return send(res, 200, { ok: true });
      }

      if (method === 'POST' && action === 'override') {
        const b = await readBody(req);
        const team = room.teams.find((t) => t.id === b.teamId);
        const qs = roomQuestions(room);
        if (!team || !qs.some((q) => q.id === b.questionId)) throw new HttpError(400, 'Unknown team or question');
        if (!team.overrides) team.overrides = {};
        if (typeof b.correct === 'boolean') team.overrides[b.questionId] = b.correct;
        else delete team.overrides[b.questionId];
        save(room.code);
        broadcast(room.code, 'override');
        return send(res, 200, { ok: true });
      }
    }
  }

  throw new HttpError(404, 'Not found');
}

// ---------- static files & hidden admin route injection ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

function serveIndex(res, isAdminPortal) {
  fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, html) => {
    if (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); return res.end('Server error'); }
    // Only inject the portal flag when the SECRET route is visited!
    const out = isAdminPortal
      ? html.replace('</head>', `<meta name="robots" content="noindex,nofollow"><script>window.__ADMIN_PORTAL__=true;window.__ADMIN_PATH__=${JSON.stringify('/' + ADMIN_ROUTE)};</script></head>`)
      : html;
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
    res.end(out);
  });
}

function serveStatic(req, res, url) {
  const cleanPath = decodeURIComponent(url.pathname);
  // Secret Admin route (supports /<ADMIN_ROUTE> and /<ADMIN_ROUTE>/<CODE>)
  if (ADMIN_ROUTE && (cleanPath === `/${ADMIN_ROUTE}` || cleanPath.startsWith(`/${ADMIN_ROUTE}/`))) {
    return serveIndex(res, true);
  }
  if (cleanPath === '/' || cleanPath === '/index.html') {
    return serveIndex(res, false);
  }
  // Never expose /admin as a discoverable route
  const file = path.normalize(path.join(PUBLIC_DIR, cleanPath));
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
  initSupabase().finally(() => {
    server.listen(PORT, () => {
      console.log(`QuizArena running on http://localhost:${PORT}`);
      console.log(`Hidden admin portal: http://localhost:${PORT}/${ADMIN_ROUTE}`);
      if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
        console.log('Warning: ADMIN_EMAIL / ADMIN_PASSWORD not set in .env');
      }
    });
  });
}
module.exports = { server, QUESTIONS };
