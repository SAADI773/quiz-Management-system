'use strict';
// QuizArena server v2 — admin-paced 7s MCQ quiz with:
//   • Hardened secret admin route (env-configurable)
//   • Persistent admin sessions (Supabase-backed, in-memory fallback)
//   • DB availability panel with per-table health check
//   • Viewer / spectator role (SSE + in-memory tracking)
//   • Question bank CRUD (admin-managed pool, importable into rooms)
//   • Per-question timer overrides
//   • Bulk question import (JSON array upload)
//   • User / team / viewer management routes
//   • Registration admin notes
//   • Zero external dependencies — run with `node server.js`
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- .env loader ----------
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
const ADMIN_EMAIL    = String(process.env.ADMIN_EMAIL    || '').trim().toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '');
// ADMIN_ROUTE must be set — no hardcoded fallback so it can't leak from source code.
if (!process.env.ADMIN_ROUTE) {
  console.error('FATAL: ADMIN_ROUTE is not set in environment. Set it in .env or your host env vars.');
  process.exit(1);
}
const ADMIN_ROUTE = String(process.env.ADMIN_ROUTE).trim().replace(/^\/+|\/+$/g, '');
const DATA_DIR       = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE     = path.join(DATA_DIR, 'state.json');
const BANK_FILE      = path.join(DATA_DIR, 'question_bank.json');
const PUBLIC_DIR     = path.join(__dirname, 'public');

const IS_DEV = String(process.env.NODE_ENV || 'development') !== 'production';
const ANSWER_GRACE_MS  = 1200;
const MAX_ANSWER_LEN   = 300;
const CODE_CHARS       = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_EXPIRY_MS   = 60 * 1000;         // 1-minute team join window
const ADMIN_TTL        = 12 * 3600 * 1000;  // 12-hour admin session
const VIEWER_TTL_MS    = 2 * 3600 * 1000;   // 2-hour viewer inactivity prune
const DEFAULT_QUESTION_TIME_SEC_FALLBACK = 7;

// ---------- question bank (default questions.json + local bank) ----------
let quizFile;
try {
  quizFile = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
} catch (e) {
  console.error('FATAL: Could not read questions.json:', e.message);
  process.exit(1);
}
const DEFAULT_QUESTION_TIME_SEC = Number(quizFile.defaultQuestionTimeSec) || DEFAULT_QUESTION_TIME_SEC_FALLBACK;
const QUESTIONS = [];
const ROUNDS = [];

quizFile.rounds.forEach((round, ri) => {
  ROUNDS.push({ index: ri, name: round.name, description: round.description || '', total: round.questions.length });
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

// ---------- question bank (admin-managed, persisted separately) ----------
let questionBank = [];
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(BANK_FILE)) {
    questionBank = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8')) || [];
  }
} catch (e) {
  console.error('Could not read question bank:', e.message);
}

function saveBank() {
  try {
    const tmp = BANK_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(questionBank));
    fs.renameSync(tmp, BANK_FILE);
  } catch (e) {
    console.error('Bank save failed:', e.message);
  }
}

// ---------- helpers ----------
function normalize(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').replace(/,(?=\d)/g, '').replace(/\s+/g, ' ').trim()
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
    timeOverrideSec: q.timeOverrideSec || null,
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
  const seen = new Map();
  for (const q of qs) {
    const rn = q.roundName || 'Admin Questions';
    if (!seen.has(rn)) seen.set(rn, { name: rn, total: 0 });
    seen.get(rn).total++;
  }
  return [...seen.values()];
}

// ---------- event config ----------
const DEFAULT_EVENT_START = String(process.env.EVENT_START_AT || '2026-12-28T18:00:00+05:00').trim();

// ---------- in-memory state ----------
let state = {
  rooms: {},
  registrations: [],
  results: [],
  eventConfig: { startAt: DEFAULT_EVENT_START, forceUnlock: false },
};
// In-memory viewer tracking: roomCode -> Map<viewerToken, viewerObj>
const viewerSessions = new Map();

try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(STATE_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state.rooms = parsed.rooms || {};
    state.registrations = Array.isArray(parsed.registrations) ? parsed.registrations : [];
    state.results = Array.isArray(parsed.results) ? parsed.results : [];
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
  return { startAt, startMs: Number.isFinite(startMs) ? startMs : null, forceUnlock, unlocked, serverNow: now };
}

// ---------- results (Quiz / Speech / Naat / custom categories) ----------
const RESULT_CATEGORY_ORDER = ['quiz', 'speech', 'naat'];
function sortResults(list) {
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
function cleanResultText(v, max) {
  return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max);
}
/* Validate/normalise result fields. With `existing`, missing fields keep
   their current values (PATCH); without it, category+name+position are
   required (POST). Throws HttpError(400) on invalid input. */
function resultFields(b, existing) {
  const src = existing || {};
  const pick = (key) => (b[key] !== undefined ? b[key] : src[key]);
  const category = cleanResultText(pick('category'), 40);
  const name = cleanResultText(pick('name'), 80);
  const position = Number(pick('position'));
  if (!category) throw new HttpError(400, 'Category is required (e.g. Quiz, Speech, Naat).');
  if (!name) throw new HttpError(400, 'Winner name is required.');
  if (!Number.isInteger(position) || position < 1 || position > 99) {
    throw new HttpError(400, 'Position must be a whole number between 1 and 99.');
  }
  return {
    category,
    position,
    name,
    teamOrInstitution: cleanResultText(pick('teamOrInstitution'), 80),
    score: cleanResultText(pick('score'), 40),
    remarks: cleanResultText(pick('remarks'), 200),
    published: b.published !== undefined ? !!b.published
      : (existing ? !!existing.published : true),
  };
}
function persistResults() {
  save();
  if (supabase.configured) {
    supabase.syncResultsToSupabase(state.results || [])
      .catch((e) => console.error('Supabase results sync failed:', e.message));
  }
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
        try { await supabase.syncRoomToSupabase(room); }
        catch (e) { console.error(`Supabase sync failed for ${code}:`, e.message); }
      }
    }
  }, 180);
}

// ---------- admin token store (in-memory + Supabase-backed) ----------
// Map<token, { exp, email }>
const adminTokens = new Map();

function getAdminSession(token) {
  if (!token) return null;
  const s = adminTokens.get(token);
  if (!s) return null;
  if (s.exp < Date.now()) { adminTokens.delete(token); return null; }
  return s;
}

async function initSupabase() {
  supabaseLastStatus = await supabase.checkConnection();

  // Restore admin sessions from Supabase on startup
  if (supabaseLastStatus.connected) {
    try {
      const sessions = await supabase.loadAdminSessions();
      for (const s of sessions) {
        adminTokens.set(s.token, { exp: s.expires_at, email: s.email });
      }
      console.log(`Restored ${sessions.length} admin session(s) from Supabase.`);
    } catch (e) {
      console.error('Could not restore admin sessions:', e.message);
    }

    // Load room state
    try {
      const remote = await supabase.loadStateFromSupabase();
      if (remote && remote.rooms && Object.keys(remote.rooms).length) {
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
      if (remote && Array.isArray(remote.results)) {
        state.results = remote.results;
      }
      persistLocal();
      console.log(`Supabase connected (${Object.keys(state.rooms).length} rooms loaded).`);
    } catch (e) {
      console.error('Supabase initial load failed:', e.message);
    }

    // Seed question bank from questions.json if bank is empty and seeding is enabled
    if (String(process.env.SUPABASE_SEED_BANK || '').toLowerCase() === 'true') {
      try {
        const seeded = await supabase.seedBankFromQuestions(QUESTIONS);
        if (seeded > 0) console.log(`Seeded ${seeded} questions into Supabase question bank.`);
      } catch (e) {
        console.error('Bank seed failed:', e.message);
      }
    }

    // Prune stale sessions and viewers
    supabase.pruneAdminSessions().catch(() => {});
  } else if (supabase.configured) {
    console.log('Supabase configured but unavailable (local JSON fallback):', supabaseLastStatus.message);
  } else {
    console.log('Supabase not configured — using local data/state.json. Fill .env to connect.');
  }
}

// ---------- SSE ----------
const sseClients = new Map(); // roomCode -> Set<{ res, role }>

function broadcast(code, type = 'update', extra = {}) {
  const set = sseClients.get(code);
  if (!set || !set.size) return;
  const payload = `data: ${JSON.stringify({ type, ts: Date.now(), ...extra })}\n\n`;
  for (const client of set) {
    try { client.res.write(payload); }
    catch { set.delete(client); }
  }
}

function addSseClient(code, res, role = 'team') {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);
  if (!sseClients.has(code)) sseClients.set(code, new Set());
  const client = { res, role };
  sseClients.get(code).add(client);
  const keepAlive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
  }, 20000);
  res.on('close', () => {
    clearInterval(keepAlive);
    const set = sseClients.get(code);
    if (set) { set.delete(client); if (!set.size) sseClients.delete(code); }
  });
}

// ---------- auto-lock timers ----------
const lockTimers = new Map();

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

// ---------- per-question timer ----------
function getQuestionTimeMs(room, question) {
  // Priority: per-question override → room-level override → room default → global default
  if (question && question.timeOverrideSec) {
    return Math.max(3, Math.min(300, Number(question.timeOverrideSec))) * 1000;
  }
  if (room.questionTimeOverrides && question && room.questionTimeOverrides[question.id]) {
    return Math.max(3, Math.min(300, Number(room.questionTimeOverrides[question.id]))) * 1000;
  }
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
  const q = qs[idx];
  const now = Date.now();
  room.status = 'running';
  room.currentIndex = idx;
  room.questionStartedAt = now;
  room.questionDeadline = now + getQuestionTimeMs(room, q);
  room.questionPhase = 'active';
  room.lockedAt = null;
  if (options.clearAnswers) {
    const qid = q.id;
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

// ---------- grading ----------
function grade(room, team) {
  const qs = roomQuestions(room);
  let score = 0, answered = 0, totalResponseMs = 0, correctResponseMs = 0;
  const results = {};
  for (const q of qs) {
    let given = '', optionIndex = null, responseMs = null, auto = false;
    const raw = team.answers ? team.answers[q.id] : undefined;
    if (raw && typeof raw === 'object' && Number.isInteger(raw.optionIndex)) {
      optionIndex = raw.optionIndex;
      given = q.options ? q.options[raw.optionIndex] : '';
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
    if (correct) { score++; if (responseMs !== null) correctResponseMs += responseMs; }
  }
  return { score, answered, totalResponseMs, correctResponseMs, results };
}

function fmtSec(ms) {
  if (!ms) return '0.0s';
  return (ms / 1000).toFixed(1) + 's';
}

function sanitizeRoomMeta(room) {
  const qs = roomQuestions(room);
  const cur = room.status === 'running' ? currentQuestion(room) : null;
  return {
    code: room.code,
    name: room.name,
    status: room.status,
    questionTimeSec: Number(room.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC,
    questionTimeOverrides: room.questionTimeOverrides || {},
    viewerAccess: room.viewerAccess || 'public',
    totalQuestions: qs.length,
    currentIndex: typeof room.currentIndex === 'number' ? room.currentIndex : -1,
    questionPhase: room.questionPhase || 'idle',
    questionStartedAt: room.questionStartedAt || null,
    questionDeadline: room.questionDeadline || null,
    // Per-question time for the current question
    currentQuestionTimeSec: cur ? Math.round(getQuestionTimeMs(room, cur) / 1000) : null,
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
      id: t.id, name: t.name, answeredCurrent: curAns !== undefined, score: g.score,
      answered: g.answered, correctResponseMs: g.correctResponseMs,
      pickedCurrent: (isReview && curAns && typeof curAns === 'object') ? curAns.optionIndex : null,
      responseMsCurrent: (curAns && typeof curAns === 'object') ? curAns.responseMs : null,
      correctCurrent: (isReview && curAns && typeof curAns === 'object') ? (curAns.optionIndex === cur.correctIndex) : null,
    };
  });

  const currentQ = cur ? {
    id: cur.id, number: cur.number, roundName: cur.roundName || 'Admin Questions',
    q: cur.q, options: cur.options || [cur.answer, '—', '—', '—'],
    correctIndex: isReview ? cur.correctIndex : null,
    myOptionIndex: myPicked, myResponseMs,
    myCorrect: isReview && myPicked !== null ? (myPicked === cur.correctIndex) : null,
    timeSec: Math.round(getQuestionTimeMs(room, cur) / 1000),
  } : null;

  return { room: sanitizeRoomMeta(room), team: { id: team.id, name: team.name }, teams: teamStats, currentQuestion: currentQ, title: quizFile.title };
}

// Viewer-safe state: same as team state but without team-specific data
function viewerStatePayload(room) {
  const cur = room.status === 'running' ? currentQuestion(room) : null;
  const isReview = room.questionPhase === 'review';

  const teamStats = room.teams.map((t) => {
    const g = grade(room, t);
    const curAns = cur && t.answers ? t.answers[cur.id] : undefined;
    return {
      id: t.id, name: t.name, answeredCurrent: curAns !== undefined, score: g.score,
      answered: g.answered,
      pickedCurrent: (isReview && curAns && typeof curAns === 'object') ? curAns.optionIndex : null,
      correctCurrent: (isReview && curAns && typeof curAns === 'object') ? (curAns.optionIndex === cur.correctIndex) : null,
    };
  });

  const currentQ = cur ? {
    id: cur.id, number: cur.number, roundName: cur.roundName || 'Admin Questions',
    q: cur.q, options: cur.options || [],
    // Viewers only see the correct answer after reveal (review phase)
    correctIndex: isReview ? cur.correctIndex : null,
    timeSec: Math.round(getQuestionTimeMs(room, cur) / 1000),
  } : null;

  return { room: sanitizeRoomMeta(room), teams: teamStats, currentQuestion: currentQ, title: quizFile.title, role: 'viewer' };
}

function adminDetail(room) {
  const qs = roomQuestions(room);
  const cur = room.status === 'running' ? currentQuestion(room) : null;
  const teams = room.teams.map((t) => {
    const g = grade(room, t);
    const curAns = cur && t.answers ? t.answers[cur.id] : undefined;
    return {
      id: t.id, name: t.name, answered: g.answered, score: g.score,
      correctResponseMs: g.correctResponseMs, answeredCurrent: curAns !== undefined,
      pickedCurrent: (curAns && typeof curAns === 'object') ? curAns.optionIndex : null,
      responseMsCurrent: (curAns && typeof curAns === 'object') ? curAns.responseMs : null,
      results: g.results,
    };
  });

  // Live viewer count for this room
  const liveViewers = viewerSessions.has(room.code) ? viewerSessions.get(room.code).size : 0;

  return {
    room: sanitizeRoomMeta(room), teams,
    questions: qs.map((q) => ({
      id: q.id, number: q.number, roundName: q.roundName || 'Admin Questions',
      q: q.q, options: q.options || null,
      correctIndex: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
      answer: q.options ? q.options[q.correctIndex] : q.answer,
      isCustom: !!q.isCustom,
      timeOverrideSec: q.timeOverrideSec || null,
    })),
    rounds: roundsFor(qs), total: qs.length, liveViewers, serverNow: Date.now(),
  };
}

function roomSummary(room) {
  const qs = roomQuestions(room);
  const liveViewers = viewerSessions.has(room.code) ? viewerSessions.get(room.code).size : 0;
  return {
    code: room.code, name: room.name, status: room.status,
    questionTimeSec: Number(room.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC,
    totalQuestions: qs.length,
    currentIndex: typeof room.currentIndex === 'number' ? room.currentIndex : -1,
    createdAt: room.createdAt,
    expectedTeams: Array.isArray(room.expectedTeams) ? room.expectedTeams : [],
    codeExpiresAt: room.codeExpiresAt || null,
    viewerAccess: room.viewerAccess || 'public',
    liveViewers,
    teams: room.teams.map((t) => ({ id: t.id, name: t.name })),
  };
}

// ---------- HTTP helpers ----------
function findTeam(token) {
  if (!token) return null;
  for (const room of Object.values(state.rooms)) {
    const team = room.teams.find((t) => t.token === token);
    if (team) return { room, team };
  }
  return null;
}

function findViewer(token) {
  if (!token) return null;
  for (const [roomCode, viewers] of viewerSessions) {
    const v = viewers.get(token);
    if (v) return { room: state.rooms[roomCode], viewer: v };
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
      if (size > 500000) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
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
  const s = getAdminSession(bearer(req));
  if (!s) throw new HttpError(401, 'Admin sign-in required');
  return s;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function rid(n) { return crypto.randomBytes(n).toString('hex'); }
function ipHash(req) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
  return ip ? crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16) : null;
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
  const timeOverrideSec = b.timeOverrideSec ? Math.max(3, Math.min(300, Number(b.timeOverrideSec))) : null;
  return { q: qText, options, correctIndex, answer: options[correctIndex], roundName, timeOverrideSec };
}

function newCode() {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < 6; j++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!state.rooms[c]) return c;
  }
  throw new Error('Could not make a unique room code');
}

// ---------- Login rate limiting: 10 attempts per IP per 15 minutes ----------
const loginAttempts = new Map(); // ipKey -> { count, resetAt }
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX = 10;
function checkLoginRateLimit(req) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  let entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    entry = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    loginAttempts.set(ip, entry);
  }
  entry.count++;
  if (entry.count > LOGIN_MAX) throw new HttpError(429, `Too many login attempts. Try again in ${Math.ceil((entry.resetAt - now) / 60000)} minute(s).`);
}
function clearLoginRateLimit(req) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
  loginAttempts.delete(ip);
}
// Prune rate limit table every 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginAttempts) { if (v.resetAt < now) loginAttempts.delete(k); }
}, 30 * 60 * 1000);
function getOrCreateViewerRoom(roomCode) {
  if (!viewerSessions.has(roomCode)) viewerSessions.set(roomCode, new Map());
  return viewerSessions.get(roomCode);
}

function pruneInactiveViewers(roomCode) {
  const viewers = viewerSessions.get(roomCode);
  if (!viewers) return;
  const cutoff = Date.now() - VIEWER_TTL_MS;
  for (const [token, v] of viewers) {
    if (v.lastSeenAt < cutoff) viewers.delete(token);
  }
  if (!viewers.size) viewerSessions.delete(roomCode);
}

// Periodically prune viewers across all rooms every 10 minutes
setInterval(() => {
  for (const code of viewerSessions.keys()) pruneInactiveViewers(code);
}, 10 * 60 * 1000);

// ---------- API ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  let m;

  // ── Health ──────────────────────────────────────────────────────────
  if (method === 'GET' && p === '/api/health') {
    return send(res, 200, {
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      database: supabase.configured
        ? (supabaseLastStatus && supabaseLastStatus.connected ? 'supabase' : 'local-fallback')
        : 'local-json',
      dbTables: supabaseLastStatus ? supabaseLastStatus.tables : {},
    });
  }

  // ── Public info ──────────────────────────────────────────────────────
  if (method === 'GET' && p === '/api/info') {
    const ev = getEventStatus();
    return send(res, 200, {
      title: quizFile.title,
      defaultQuestionTimeSec: DEFAULT_QUESTION_TIME_SEC,
      totalQuestions: QUESTIONS.length,
      rounds: ROUNDS,
      event: ev,
      pendingRequestsCount: (state.registrations || []).filter((r) => r.status === 'pending').length,
      resultsCount: (state.results || []).filter((r) => r.published).length,
    });
  }

  // ── Public results (Quiz / Speech / Naat / ...) ─────────────────────
  if (method === 'GET' && p === '/api/results') {
    const results = sortResults((state.results || []).filter((r) => r.published));
    return send(res, 200, { results, event: getEventStatus() });
  }

  // ── Team registration request ───────────────────────────────────────
  if (method === 'POST' && p === '/api/register-request') {
    const b = await readBody(req);
    const teamName    = String(b.teamName    || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    const captainName = String(b.captainName || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const contact     = String(b.contact     || '').trim().slice(0, 60);
    const note        = String(b.note        || '').trim().slice(0, 200);
    if (teamName.length < 2)    throw new HttpError(400, 'Team name must be at least 2 characters.');
    if (captainName.length < 2) throw new HttpError(400, 'Captain name must be at least 2 characters.');
    if (contact.length < 5)     throw new HttpError(400, 'Enter a valid email or WhatsApp/phone number.');
    if (!Array.isArray(state.registrations)) state.registrations = [];
    const dup = state.registrations.find(
      (r) => r.status !== 'rejected' && r.teamName.toLowerCase() === teamName.toLowerCase()
    );
    if (dup) throw new HttpError(409, 'A registration request with that team name already exists.');
    const reg = { id: 'reg_' + rid(5), teamName, captainName, contact, note, adminNote: '', status: 'pending', createdAt: Date.now() };
    state.registrations.unshift(reg);
    save();
    if (supabase.configured) {
      supabase.syncRegistrationToSupabase(reg).catch((e) => console.error('Supabase reg sync failed:', e.message));
    }
    return send(res, 201, { ok: true, registration: { id: reg.id, teamName: reg.teamName, status: reg.status, createdAt: reg.createdAt } });
  }

  // ── Registration status check (for teams to look up their own request) ──
  if (method === 'GET' && (m = p.match(/^\/api\/registration-status\/([a-zA-Z0-9_-]+)$/))) {
    const id = m[1];
    const reg = (state.registrations || []).find((r) => r.id === id);
    if (!reg) throw new HttpError(404, 'Registration not found.');
    return send(res, 200, { id: reg.id, teamName: reg.teamName, status: reg.status, adminNote: reg.adminNote || '', createdAt: reg.createdAt });
  }

  // ── SSE event streams ────────────────────────────────────────────────
  if (method === 'GET' && p === '/api/events') {
    const role  = url.searchParams.get('role');
    const token = url.searchParams.get('token') || '';

    if (role === 'team') {
      const found = findTeam(token);
      if (!found) throw new HttpError(401, 'Team not found');
      return addSseClient(found.room.code, res, 'team');
    }

    if (role === 'viewer') {
      const code = String(url.searchParams.get('code') || '').toUpperCase();
      const room = state.rooms[code];
      if (!room) throw new HttpError(404, 'Room not found');
      // Check viewer access
      if (room.viewerAccess === 'code') {
        const vc = url.searchParams.get('viewerCode') || '';
        if (!room.viewerCode || !safeEqual(vc, room.viewerCode)) {
          throw new HttpError(403, 'Viewer access code required');
        }
      }
      // Register or touch viewer session
      const viewers = getOrCreateViewerRoom(code);
      let viewer = viewers.get(token);
      if (!viewer) {
        viewer = { id: rid(8), token, roomCode: code, displayName: 'Viewer', joinedAt: Date.now(), lastSeenAt: Date.now() };
        viewers.set(token, viewer);
        if (supabase.configured) supabase.upsertViewer(viewer).catch(() => {});
      } else {
        viewer.lastSeenAt = Date.now();
        if (supabase.configured) supabase.touchViewer(token).catch(() => {});
      }
      return addSseClient(code, res, 'viewer');
    }

    if (role === 'admin') {
      const code = String(url.searchParams.get('code') || '').toUpperCase();
      if (!getAdminSession(token) || !state.rooms[code]) throw new HttpError(401, 'Unauthorized');
      return addSseClient(code, res, 'admin');
    }

    throw new HttpError(400, 'Invalid stream role');
  }

  // ── Team: join room ─────────────────────────────────────────────────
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
      if (!matched) throw new HttpError(403, 'This passcode is reserved. Enter your exact registered team name.');
    }
    if (room.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
      throw new HttpError(409, 'This team has already registered with this code.');
    }
    const team = { id: rid(4), name, token: rid(16), joinedAt: Date.now(), answers: {}, overrides: {} };
    room.teams.push(team);
    if (room.teams.length >= 2) room.codeExpiresAt = null;
    save(room.code);
    broadcast(room.code, 'team_joined');
    return send(res, 200, { token: team.token, code: room.code });
  }

  // ── Viewer: join room (get a viewer token + initial state) ──────────
  if (method === 'POST' && p === '/api/viewer/join') {
    const b = await readBody(req);
    const code = String(b.code || '').trim().toUpperCase();
    const displayName = String(b.displayName || 'Viewer').trim().slice(0, 30) || 'Viewer';
    const room = state.rooms[code];
    if (!room) throw new HttpError(404, 'Room not found.');
    if (room.viewerAccess === 'code') {
      const vc = String(b.viewerCode || '').trim();
      if (!room.viewerCode || !safeEqual(vc, room.viewerCode)) {
        throw new HttpError(403, 'Viewer access code is incorrect.');
      }
    }
    const token = rid(16);
    const viewer = {
      id: rid(8), token, roomCode: code, displayName,
      joinedAt: Date.now(), lastSeenAt: Date.now(),
      ipHash: ipHash(req),
      userAgentHint: (req.headers['user-agent'] || '').slice(0, 80),
    };
    getOrCreateViewerRoom(code).set(token, viewer);
    if (supabase.configured) supabase.upsertViewer(viewer).catch(() => {});
    return send(res, 200, { token, code, state: viewerStatePayload(room) });
  }

  // ── Viewer: current state ───────────────────────────────────────────
  if (method === 'GET' && p === '/api/viewer/state') {
    const token = bearer(req);
    const found = findViewer(token);
    if (!found || !found.room) throw new HttpError(401, 'Viewer session not found. Rejoin as a viewer.');
    const { room, viewer } = found;
    viewer.lastSeenAt = Date.now();
    if (supabase.configured) supabase.touchViewer(token).catch(() => {});
    if (refresh(room)) broadcast(room.code, 'locked');
    return send(res, 200, viewerStatePayload(room));
  }

  // ── Team: current state ─────────────────────────────────────────────
  if (method === 'GET' && p === '/api/team/state') {
    const found = findTeam(bearer(req));
    if (!found) throw new HttpError(401, 'Team not found. Join again with the passcode.');
    const { room, team } = found;
    if (refresh(room)) broadcast(room.code, 'locked');
    return send(res, 200, teamStatePayload(room, team));
  }

  // ── Team: submit answer ─────────────────────────────────────────────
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
    const limitMs = getQuestionTimeMs(room, cur);
    const responseMs = Math.max(0, Math.min(limitMs, now - (room.questionStartedAt || now)));
    team.answers[cur.id] = { optionIndex, text: cur.options ? cur.options[optionIndex] : '', answeredAt: now, responseMs };
    const justLocked = refresh(room);
    save(room.code);
    broadcast(room.code, justLocked ? 'locked' : 'answered');
    return send(res, 200, { ok: true, state: teamStatePayload(room, team) });
  }

  // ── Admin: login ────────────────────────────────────────────────────
  if (method === 'POST' && p === '/api/admin/login') {
    checkLoginRateLimit(req);
    const b = await readBody(req);
    const email    = String(b.email    || '').trim().toLowerCase();
    const password = String(b.password || '');

    if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
      throw new HttpError(500, 'Admin credentials not configured. Set ADMIN_EMAIL and ADMIN_PASSWORD in environment.');
    }

    let ok = false;
    if (supabase.configured && supabase.useAuth) {
      const authRes = await supabase.verifyAdminAuth(email, password);
      ok = !!(authRes && authRes.ok && safeEqual(email, ADMIN_EMAIL));
    } else {
      ok = safeEqual(email, ADMIN_EMAIL) && safeEqual(password, ADMIN_PASSWORD);
    }

    if (!ok) {
      await new Promise((r) => setTimeout(r, 600));
      throw new HttpError(401, 'Invalid admin email or password.');
    }

    clearLoginRateLimit(req);
    const token = rid(24);
    const exp = Date.now() + ADMIN_TTL;
    adminTokens.set(token, { exp, email });
    if (supabase.configured) supabase.saveAdminSession(token, email, exp, ipHash(req)).catch(() => {});
    return send(res, 200, { token, email });
  }

  // ── Admin: logout ───────────────────────────────────────────────────
  if (method === 'POST' && p === '/api/admin/logout') {
    const token = bearer(req);
    if (token) {
      adminTokens.delete(token);
      if (supabase.configured) supabase.deleteAdminSession(token).catch(() => {});
    }
    return send(res, 200, { ok: true });
  }

  // ── Admin: authenticated routes ─────────────────────────────────────
  if (p.startsWith('/api/admin/')) {
    const session = requireAdmin(req);
    // Touch session on every admin request to track last-used
    if (supabase.configured) supabase.touchAdminSession(bearer(req)).catch(() => {});

    // ── DB status & sync ──────────────────────────────────────────────
    if (method === 'GET' && p === '/api/admin/supabase/status') {
      supabaseLastStatus = await supabase.checkConnection();
      return send(res, 200, { ...supabaseLastStatus, adminEmail: session.email });
    }
    if (method === 'POST' && p === '/api/admin/supabase/sync') {
      if (!supabase.configured) throw new HttpError(400, 'Supabase is not configured in .env.');
      const count = await supabase.syncAllRooms(state.rooms, state.registrations, state.eventConfig, state.results);
      supabaseLastStatus = await supabase.checkConnection();
      return send(res, 200, { ok: true, syncedRooms: count, status: supabaseLastStatus });
    }

    // ── Event config ──────────────────────────────────────────────────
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
      if (supabase.configured) supabase.syncEventSettingToSupabase(state.eventConfig).catch(() => {});
      return send(res, 200, getEventStatus());
    }

    // ── Registrations management ──────────────────────────────────────
    if (method === 'GET' && p === '/api/admin/registrations') {
      const filter = url.searchParams.get('status'); // ?status=pending|approved|rejected
      let list = state.registrations || [];
      if (filter && ['pending','approved','rejected'].includes(filter)) {
        list = list.filter((r) => r.status === filter);
      }
      return send(res, 200, { registrations: list });
    }

    if ((m = p.match(/^\/api\/admin\/registrations\/([a-zA-Z0-9_-]+)(?:\/(status|note))?$/))) {
      const id = m[1];
      const action = m[2];
      const idx = (state.registrations || []).findIndex((r) => r.id === id);
      if (idx === -1) throw new HttpError(404, 'Registration not found.');

      if (method === 'POST' && action === 'status') {
        const b = await readBody(req);
        if (!['pending','approved','rejected'].includes(b.status)) throw new HttpError(400, 'Invalid status.');
        state.registrations[idx].status = b.status;
        if (b.adminNote !== undefined) state.registrations[idx].adminNote = String(b.adminNote || '').trim().slice(0, 200);
        save();
        if (supabase.configured) supabase.syncRegistrationToSupabase(state.registrations[idx]).catch(() => {});
        return send(res, 200, { ok: true, registration: state.registrations[idx] });
      }
      if (method === 'PATCH' && action === 'note') {
        const b = await readBody(req);
        state.registrations[idx].adminNote = String(b.adminNote || '').trim().slice(0, 200);
        save();
        if (supabase.configured) supabase.syncRegistrationToSupabase(state.registrations[idx]).catch(() => {});
        return send(res, 200, { ok: true });
      }
      if (method === 'DELETE' && !action) {
        state.registrations.splice(idx, 1);
        save();
        if (supabase.configured) supabase.deleteRegistrationFromSupabase(id).catch(() => {});
        return send(res, 200, { ok: true });
      }
    }

    // ── Results management (Quiz / Speech / Naat / ...) ────────────────
    if (method === 'GET' && p === '/api/admin/results') {
      return send(res, 200, { results: sortResults(state.results || []) });
    }
    if (method === 'POST' && p === '/api/admin/results') {
      const b = await readBody(req);
      const fields = resultFields(b, null);
      if (!Array.isArray(state.results)) state.results = [];
      const now = Date.now();
      const result = { id: 'res_' + rid(5), ...fields, createdAt: now, updatedAt: now };
      state.results.push(result);
      persistResults();
      return send(res, 201, { ok: true, result });
    }
    if ((m = p.match(/^\/api\/admin\/results\/([a-zA-Z0-9_-]+)$/))) {
      const id = m[1];
      const idx = (state.results || []).findIndex((r) => r.id === id);
      if (idx === -1) throw new HttpError(404, 'Result not found.');
      if (method === 'PATCH') {
        const b = await readBody(req);
        const fields = resultFields(b, state.results[idx]);
        state.results[idx] = { ...state.results[idx], ...fields, updatedAt: Date.now() };
        persistResults();
        return send(res, 200, { ok: true, result: state.results[idx] });
      }
      if (method === 'DELETE') {
        state.results.splice(idx, 1);
        persistResults();
        return send(res, 200, { ok: true });
      }
    }

    // ── Viewers management (read-only list per room) ───────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/viewers$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      pruneInactiveViewers(room.code);
      const inMem = viewerSessions.has(room.code)
        ? [...viewerSessions.get(room.code).values()].map((v) => ({
            id: v.id, displayName: v.displayName, joinedAt: v.joinedAt,
            lastSeenAt: v.lastSeenAt, active: Date.now() - v.lastSeenAt < 60000,
          }))
        : [];
      // Also fetch from Supabase for historical viewers
      const dbViewers = supabase.configured ? await supabase.getViewersForRoom(room.code) : [];
      return send(res, 200, { liveCount: inMem.filter((v) => v.active).length, viewers: inMem, dbViewers });
    }

    // ── Room viewer settings (access mode + code) ─────────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/viewer-settings$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      if (method === 'GET') {
        return send(res, 200, { viewerAccess: room.viewerAccess || 'public', viewerCode: room.viewerCode || null });
      }
      if (method === 'POST') {
        const b = await readBody(req);
        if (b.viewerAccess !== undefined) {
          if (!['public','code'].includes(b.viewerAccess)) throw new HttpError(400, 'Invalid viewer access mode.');
          room.viewerAccess = b.viewerAccess;
        }
        if (b.viewerAccess === 'code' && !room.viewerCode) {
          room.viewerCode = rid(4).toUpperCase(); // auto-generate a 8-char hex code
        }
        if (b.viewerCode !== undefined) room.viewerCode = String(b.viewerCode || '').trim().slice(0, 20) || null;
        save(room.code);
        return send(res, 200, { ok: true, viewerAccess: room.viewerAccess, viewerCode: room.viewerCode });
      }
    }

    // ── Question bank ─────────────────────────────────────────────────
    if (method === 'GET' && p === '/api/admin/question-bank') {
      // Merge local bank + Supabase bank (Supabase wins on id conflict)
      let bank = [...questionBank];
      if (supabase.configured) {
        try {
          const remote = await supabase.loadBankFromSupabase();
          if (remote && remote.length) {
            const localIds = new Set(bank.map((q) => q.id));
            for (const rq of remote) {
              const q = {
                id: rq.id, roundName: rq.round_name, q: rq.q,
                options: rq.options, correctIndex: rq.correct_index,
                answer: rq.answer, tags: rq.tags || [],
                difficulty: rq.difficulty || 'medium', source: rq.source || 'manual',
                createdAt: Number(rq.created_at) || Date.now(),
              };
              if (localIds.has(q.id)) {
                const idx = bank.findIndex((b) => b.id === q.id);
                if (idx !== -1) bank[idx] = q;
              } else {
                bank.push(q);
              }
            }
          }
        } catch { /* non-fatal */ }
      }
      const roundFilter = url.searchParams.get('roundName');
      const diffFilter  = url.searchParams.get('difficulty');
      if (roundFilter) bank = bank.filter((q) => q.roundName === roundFilter);
      if (diffFilter)  bank = bank.filter((q) => q.difficulty === diffFilter);
      return send(res, 200, { total: bank.length, questions: bank });
    }

    if (method === 'POST' && p === '/api/admin/question-bank') {
      const b = await readBody(req);
      const valid = validateMcq(b);
      const tags = Array.isArray(b.tags) ? b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean) : [];
      const difficulty = ['easy','medium','hard'].includes(b.difficulty) ? b.difficulty : 'medium';
      const q = {
        id: 'bank_' + rid(6),
        roundName: valid.roundName,
        q: valid.q,
        options: valid.options,
        correctIndex: valid.correctIndex,
        answer: valid.answer,
        tags,
        difficulty,
        source: 'manual',
        createdAt: Date.now(),
      };
      questionBank.push(q);
      saveBank();
      if (supabase.configured) supabase.syncBankQuestionToSupabase(q).catch(() => {});
      return send(res, 201, { ok: true, question: q });
    }

    // Bulk import: POST /api/admin/question-bank/import with { questions: [...] }
    if (method === 'POST' && p === '/api/admin/question-bank/import') {
      const b = await readBody(req);
      if (!Array.isArray(b.questions) || !b.questions.length) throw new HttpError(400, 'Provide a questions array.');
      if (b.questions.length > 200) throw new HttpError(400, 'Maximum 200 questions per import.');
      const added = [];
      for (const raw of b.questions) {
        try {
          const valid = validateMcq(raw);
          const tags = Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean) : [];
          const difficulty = ['easy','medium','hard'].includes(raw.difficulty) ? raw.difficulty : 'medium';
          const q = {
            id: 'bank_' + rid(6),
            roundName: valid.roundName, q: valid.q, options: valid.options,
            correctIndex: valid.correctIndex, answer: valid.answer,
            tags, difficulty, source: 'json_import', createdAt: Date.now(),
          };
          questionBank.push(q);
          if (supabase.configured) supabase.syncBankQuestionToSupabase(q).catch(() => {});
          added.push(q.id);
        } catch { /* skip invalid rows */ }
      }
      saveBank();
      return send(res, 200, { ok: true, imported: added.length, skipped: b.questions.length - added.length });
    }

    if ((m = p.match(/^\/api\/admin\/question-bank\/([a-zA-Z0-9_-]+)$/))) {
      const id = m[1];
      const idx = questionBank.findIndex((q) => q.id === id);

      if (method === 'PUT') {
        if (idx === -1) throw new HttpError(404, 'Question not found in local bank.');
        const b = await readBody(req);
        const valid = validateMcq(b);
        const tags = Array.isArray(b.tags) ? b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean) : questionBank[idx].tags || [];
        const difficulty = ['easy','medium','hard'].includes(b.difficulty) ? b.difficulty : questionBank[idx].difficulty;
        questionBank[idx] = { ...questionBank[idx], ...valid, tags, difficulty };
        saveBank();
        if (supabase.configured) supabase.syncBankQuestionToSupabase(questionBank[idx]).catch(() => {});
        return send(res, 200, { ok: true });
      }
      if (method === 'DELETE') {
        if (idx !== -1) questionBank.splice(idx, 1);
        saveBank();
        if (supabase.configured) supabase.deleteBankQuestionFromSupabase(id).catch(() => {});
        return send(res, 200, { ok: true });
      }
    }

    // Import bank questions into a room
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/import-bank$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      if (room.status !== 'lobby') throw new HttpError(409, 'Can only import questions into a lobby room.');
      const b = await readBody(req);
      if (!Array.isArray(b.questionIds) || !b.questionIds.length) throw new HttpError(400, 'Provide questionIds array.');
      if (!Array.isArray(room.questions)) room.questions = [];
      let imported = 0;
      for (const qid of b.questionIds) {
        const bq = questionBank.find((q) => q.id === qid);
        if (!bq) continue;
        room.questions.push({
          id: 'cq_' + rid(4),
          number: room.questions.length + 1,
          round: 99,
          roundName: bq.roundName,
          q: bq.q, options: bq.options, correctIndex: bq.correctIndex, answer: bq.answer,
          isCustom: true, timeOverrideSec: null,
        });
        imported++;
      }
      renumberQuestions(room);
      save(room.code);
      broadcast(room.code, 'questions_updated');
      return send(res, 200, { ok: true, imported });
    }

    // ── Rooms list ────────────────────────────────────────────────────
    if (method === 'GET' && p === '/api/admin/rooms') {
      Object.values(state.rooms).forEach(refresh);
      const list = Object.values(state.rooms)
        .filter((r) => !r.archived)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(roomSummary);
      return send(res, 200, { rooms: list, adminEmail: session.email });
    }

    // ── Create room ───────────────────────────────────────────────────
    if (method === 'POST' && p === '/api/admin/rooms') {
      const b = await readBody(req);
      const qSec = Math.max(3, Math.min(60, Math.round(Number(b.questionTimeSec) || DEFAULT_QUESTION_TIME_SEC)));
      const mode = ['custom','rounds','default'].includes(b.mode) ? b.mode : 'default';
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

      const viewerAccess = b.viewerAccess === 'code' ? 'code' : 'public';
      const viewerCode = viewerAccess === 'code' ? (String(b.viewerCode || '').trim().slice(0, 20) || rid(4).toUpperCase()) : null;

      const code = newCode();
      const room = {
        code, name: String(b.name || '').trim().slice(0, 60),
        status: 'lobby', questionTimeSec: qSec, questionTimeOverrides: {},
        viewerAccess, viewerCode,
        currentIndex: -1, questionPhase: 'idle',
        questionStartedAt: null, questionDeadline: null,
        expectedTeams, codeExpiresAt, questions: roomQs,
        createdAt: Date.now(), teams: [], archived: false,
      };
      state.rooms[code] = room;
      save(code);
      return send(res, 200, { code, expectedTeams, codeExpiresAt, viewerAccess, viewerCode, serverNow: Date.now() });
    }

    // ── Question CRUD inside a room ───────────────────────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/questions(?:\/([a-zA-Z0-9_-]+))?$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      if (!Array.isArray(room.questions)) {
        room.questions = QUESTIONS.map((q, i) => cloneQuestionForRoom(q, i + 1));
      }
      const qid = m[2];

      if (method === 'POST' && !qid) {
        const b = await readBody(req);
        const valid = validateMcq(b);
        const newQ = {
          id: 'cq_' + rid(4), number: room.questions.length + 1, round: 99,
          roundName: valid.roundName, q: valid.q, options: valid.options,
          correctIndex: valid.correctIndex, answer: valid.answer,
          isCustom: true, timeOverrideSec: valid.timeOverrideSec,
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
        room.questions[idx] = { ...room.questions[idx], q: valid.q, options: valid.options, correctIndex: valid.correctIndex, answer: valid.answer, roundName: valid.roundName, timeOverrideSec: valid.timeOverrideSec, isCustom: true };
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
      // GET: list questions for a room
      if (method === 'GET' && !qid) {
        const qs = roomQuestions(room);
        return send(res, 200, { total: qs.length, questions: qs.map((q) => ({ id: q.id, number: q.number, roundName: q.roundName, q: q.q, options: q.options, correctIndex: q.correctIndex, answer: q.answer, isCustom: !!q.isCustom, timeOverrideSec: q.timeOverrideSec || null })) });
      }
    }

    // ── Per-question timer override ───────────────────────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/questions\/([a-zA-Z0-9_-]+)\/timer$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      const qid = m[2];
      const q = (room.questions || []).find((q) => q.id === qid);
      if (!q) throw new HttpError(404, 'Question not found');
      if (method === 'POST') {
        const b = await readBody(req);
        if (b.timeOverrideSec === null || b.timeOverrideSec === undefined) {
          q.timeOverrideSec = null;
        } else {
          const sec = Number(b.timeOverrideSec);
          if (!Number.isFinite(sec) || sec < 3 || sec > 300) throw new HttpError(400, 'Timer override must be 3–300 seconds.');
          q.timeOverrideSec = sec;
        }
        save(room.code);
        return send(res, 200, { ok: true, timeOverrideSec: q.timeOverrideSec });
      }
    }

    // ── Room-level timer override map ─────────────────────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})\/timer$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      if (method === 'GET') {
        return send(res, 200, { questionTimeSec: room.questionTimeSec, questionTimeOverrides: room.questionTimeOverrides || {} });
      }
      if (method === 'POST') {
        const b = await readBody(req);
        if (b.questionTimeSec !== undefined) {
          const sec = Math.max(3, Math.min(60, Number(b.questionTimeSec)));
          if (!Number.isFinite(sec)) throw new HttpError(400, 'Invalid seconds.');
          room.questionTimeSec = sec;
        }
        if (b.questionTimeOverrides !== undefined) {
          if (typeof b.questionTimeOverrides !== 'object') throw new HttpError(400, 'questionTimeOverrides must be an object.');
          room.questionTimeOverrides = b.questionTimeOverrides;
        }
        save(room.code);
        return send(res, 200, { ok: true, questionTimeSec: room.questionTimeSec, questionTimeOverrides: room.questionTimeOverrides });
      }
    }

    // ── Room control actions ──────────────────────────────────────────
    if ((m = p.match(/^\/api\/admin\/rooms\/([A-Z0-9]{6})(?:\/(start|next|prev|jump|reveal|restart-timer|end|override|regenerate-code|archive))?$/))) {
      const room = state.rooms[m[1]];
      if (!room) throw new HttpError(404, 'Room not found');
      if (refresh(room)) broadcast(room.code, 'locked');
      const action = m[2];

      if (method === 'GET' && !action) return send(res, 200, adminDetail(room));

      if (method === 'POST' && action === 'regenerate-code') {
        if (room.status !== 'lobby') throw new HttpError(409, 'Can only regenerate passcode in lobby.');
        const newC = newCode();
        const oldC = room.code;
        room.code = newC;
        room.codeExpiresAt = Date.now() + CODE_EXPIRY_MS;
        delete state.rooms[oldC];
        state.rooms[newC] = room;
        dirtyRooms.delete(oldC);
        save(newC);
        if (supabase.configured) supabase.deleteRoomFromSupabase(oldC).catch(() => {});
        return send(res, 200, { ok: true, code: newC, codeExpiresAt: room.codeExpiresAt, serverNow: Date.now() });
      }

      if (method === 'POST' && action === 'archive') {
        room.archived = true;
        save(room.code);
        return send(res, 200, { ok: true });
      }

      if (method === 'DELETE' && !action) {
        clearLockTimer(room.code);
        delete state.rooms[room.code];
        dirtyRooms.delete(room.code);
        persistLocal();
        if (supabase.configured) supabase.deleteRoomFromSupabase(room.code).catch(() => {});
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

// ---------- Static files & admin portal injection ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
  '.json': 'application/json',
};

function serveIndex(res, isAdminPortal) {
  fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, html) => {
    if (err) { res.writeHead(500, { 'Content-Type': 'text/plain' }); return res.end('Server error'); }
    const out = isAdminPortal
      ? html.replace('</head>',
          `<meta name="robots" content="noindex,nofollow">`
          + `<script>window.__ADMIN_PORTAL__=true;window.__ADMIN_PATH__=${JSON.stringify('/' + ADMIN_ROUTE)};</script></head>`)
      : html;
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
    res.end(out);
  });
}

function serveStatic(req, res, url) {
  const cleanPath = decodeURIComponent(url.pathname);
  // Secret admin portal (supports /<ADMIN_ROUTE> and /<ADMIN_ROUTE>/*)
  if (ADMIN_ROUTE && (cleanPath === `/${ADMIN_ROUTE}` || cleanPath.startsWith(`/${ADMIN_ROUTE}/`))) {
    return serveIndex(res, true);
  }
  // Viewer route: /watch/<CODE> → inject viewer portal flag
  if ((m => m && m[1])(cleanPath.match(/^\/watch\/([A-Z0-9]{6})$/i))) {
    const code = cleanPath.split('/')[2].toUpperCase();
    fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, html) => {
      if (err) { res.writeHead(500); return res.end('Server error'); }
      const out = html.replace('</head>',
        `<script>window.__VIEWER_PORTAL__=true;window.__VIEWER_ROOM__=${JSON.stringify(code)};</script></head>`);
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(out);
    });
    return;
  }
  if (cleanPath === '/' || cleanPath === '/index.html') return serveIndex(res, false);
  const file = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  // CORS: wildcard only in local dev, locked to same-origin in production
  const origin = req.headers.origin || '';
  const allowOrigin = IS_DEV ? '*' : origin;
  if (allowOrigin) res.setHeader('Access-Control-Allow-Origin', allowOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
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
      console.log(`QuizArena v2 running on http://localhost:${PORT}`);
      if (IS_DEV) console.log(`Admin portal: http://localhost:${PORT}/${ADMIN_ROUTE}`);
      if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
        console.warn('Warning: ADMIN_EMAIL / ADMIN_PASSWORD not set in environment');
      }
    });
  });
}

module.exports = { server, QUESTIONS };
