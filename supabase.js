'use strict';
// QuizArena — Supabase PostgREST & Auth adapter (zero external deps, Node 18+ fetch).
// Service role key is strictly server-side only.

const crypto = require('crypto');

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const USE_SUPABASE_AUTH = String(process.env.SUPABASE_USE_AUTH || '').toLowerCase() === 'true';

const configured = Boolean(SUPABASE_URL && SUPABASE_KEY && /^https?:\/\//.test(SUPABASE_URL));

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function rest(path, options = {}) {
  if (!configured) throw new Error('Supabase is not configured');
  const url = `${SUPABASE_URL}/rest/v1/${path}`;
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: headers(options.headers),
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const msg = (data && data.message) || (typeof data === 'string' ? data : `Supabase HTTP ${res.status}`);
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- Auth ----------

async function verifyAdminAuth(email, password) {
  if (!configured || !USE_SUPABASE_AUTH) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return { ok: false };
  const data = await res.json();
  return { ok: true, user: data.user || null };
}

// ---------- Connection health check ----------

async function checkConnection() {
  if (!configured) {
    return {
      configured: false,
      connected: false,
      mode: 'local-json',
      useAuth: USE_SUPABASE_AUTH,
      tables: {},
      message: 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to .env, then run supabase/schema.sql.',
    };
  }
  try {
    // Check all 8 tables in parallel to surface missing tables quickly
    const checks = await Promise.allSettled([
      rest('quiz_rooms?select=code&limit=1'),
      rest('quiz_questions?select=id&limit=1'),
      rest('quiz_teams?select=id&limit=1'),
      rest('quiz_answers?select=team_id&limit=1'),
      rest('quiz_registrations?select=id&limit=1'),
      rest('quiz_settings?select=key&limit=1'),
      rest('quiz_viewers?select=id&limit=1'),
      rest('quiz_admin_sessions?select=token&limit=1'),
      rest('quiz_question_bank?select=id&limit=1'),
    ]);
    const names = ['quiz_rooms','quiz_questions','quiz_teams','quiz_answers',
                   'quiz_registrations','quiz_settings','quiz_viewers',
                   'quiz_admin_sessions','quiz_question_bank'];
    const tables = {};
    let allOk = true;
    checks.forEach((r, i) => {
      tables[names[i]] = r.status === 'fulfilled' ? 'ok' : 'missing';
      if (r.status !== 'fulfilled') allOk = false;
    });
    const missingList = Object.entries(tables).filter(([,v]) => v === 'missing').map(([k]) => k);
    return {
      configured: true,
      connected: allOk,
      partial: !allOk && checks[0].status === 'fulfilled', // core table ok but extras missing
      mode: allOk ? 'supabase' : 'local-fallback',
      url: SUPABASE_URL,
      useAuth: USE_SUPABASE_AUTH,
      tables,
      missing: missingList,
      message: allOk
        ? 'All tables connected to Supabase Postgres.'
        : `Missing tables: ${missingList.join(', ')}. Run supabase/schema.sql to create them.`,
    };
  } catch (e) {
    return {
      configured: true,
      connected: false,
      partial: false,
      mode: 'local-fallback',
      url: SUPABASE_URL,
      useAuth: USE_SUPABASE_AUTH,
      tables: {},
      missing: [],
      message: `Supabase unreachable: ${e.message}`,
    };
  }
}

// ---------- Admin session persistence ----------

async function saveAdminSession(token, email, expiresAt, ipHash) {
  if (!configured) return;
  const now = Date.now();
  await rest('quiz_admin_sessions?on_conflict=token', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: { token, email, created_at: now, expires_at: expiresAt, last_used_at: now, ip_hash: ipHash || null },
  }).catch(() => {}); // non-fatal
}

async function touchAdminSession(token) {
  if (!configured) return;
  await rest(`quiz_admin_sessions?token=eq.${encodeURIComponent(token)}`, {
    method: 'PATCH',
    body: { last_used_at: Date.now() },
  }).catch(() => {});
}

async function deleteAdminSession(token) {
  if (!configured) return;
  await rest(`quiz_admin_sessions?token=eq.${encodeURIComponent(token)}`, { method: 'DELETE' }).catch(() => {});
}

async function loadAdminSessions() {
  if (!configured) return [];
  const now = Date.now();
  try {
    return await rest(`quiz_admin_sessions?expires_at=gt.${now}&order=last_used_at.desc`) || [];
  } catch { return []; }
}

async function pruneAdminSessions() {
  if (!configured) return;
  const now = Date.now();
  await rest(`quiz_admin_sessions?expires_at=lt.${now}`, { method: 'DELETE' }).catch(() => {});
}

// ---------- State loading from Supabase ----------

async function loadStateFromSupabase() {
  if (!configured) return null;
  const [roomsR, questionsR, teamsR, answersR, registrationsR, settingsR] = await Promise.allSettled([
    rest('quiz_rooms?select=*&archived=eq.false&order=created_at.desc'),
    rest('quiz_questions?select=*&order=number.asc'),
    rest('quiz_teams?select=*&order=joined_at.asc'),
    rest('quiz_answers?select=*'),
    rest('quiz_registrations?select=*&order=created_at.desc'),
    rest('quiz_settings?select=*'),
  ]);
  const rooms         = roomsR.status         === 'fulfilled' ? roomsR.value         : [];
  const questions     = questionsR.status     === 'fulfilled' ? questionsR.value     : [];
  const teams         = teamsR.status         === 'fulfilled' ? teamsR.value         : [];
  const answers       = answersR.status       === 'fulfilled' ? answersR.value       : [];
  const registrations = registrationsR.status === 'fulfilled' ? registrationsR.value : [];
  const settings      = settingsR.status      === 'fulfilled' ? settingsR.value      : [];
  if (roomsR.status !== 'fulfilled') console.error('Supabase quiz_rooms load failed:', roomsR.reason?.message);

  const map = {};
  for (const r of rooms || []) {
    map[r.code] = {
      code: r.code,
      name: r.name || '',
      status: r.status || 'lobby',
      questionTimeSec: Number(r.question_time_sec) || 7,
      questionTimeOverrides: (r.question_time_overrides && typeof r.question_time_overrides === 'object')
        ? r.question_time_overrides : {},
      viewerAccess: r.viewer_access || 'public',
      viewerCode: r.viewer_code || null,
      currentIndex: typeof r.current_index === 'number' ? r.current_index : -1,
      questionPhase: r.question_phase || 'idle',
      questionStartedAt: r.question_started_at ? Number(r.question_started_at) : null,
      questionDeadline: r.question_deadline ? Number(r.question_deadline) : null,
      lockedAt: r.locked_at ? Number(r.locked_at) : null,
      createdAt: Number(r.created_at) || Date.now(),
      startedAt: r.started_at ? Number(r.started_at) : null,
      finishedAt: r.finished_at ? Number(r.finished_at) : null,
      expectedTeams: Array.isArray(r.expected_teams) ? r.expected_teams : [],
      codeExpiresAt: r.code_expires_at ? Number(r.code_expires_at) : null,
      archived: !!r.archived,
      questions: [],
      teams: [],
    };
  }

  for (const q of questions || []) {
    const room = map[q.room_code];
    if (!room) continue;
    room.questions.push({
      id: q.id,
      number: Number(q.number),
      round: Number(q.round_idx) || 0,
      roundName: q.round_name || 'Admin Questions',
      q: q.q,
      options: Array.isArray(q.options) ? q.options : null,
      correctIndex: Number(q.correct_index) || 0,
      answer: q.answer,
      isCustom: !!q.is_custom,
      timeOverrideSec: q.time_override_sec ? Number(q.time_override_sec) : null,
    });
  }

  const teamById = {};
  for (const t of teams || []) {
    const room = map[t.room_code];
    if (!room) continue;
    const teamObj = {
      id: t.id,
      name: t.name,
      token: t.token,
      joinedAt: Number(t.joined_at) || Date.now(),
      answers: {},
      overrides: t.overrides && typeof t.overrides === 'object' ? t.overrides : {},
    };
    room.teams.push(teamObj);
    teamById[t.id] = teamObj;
  }

  for (const a of answers || []) {
    const team = teamById[a.team_id];
    if (!team) continue;
    team.answers[a.question_id] = {
      optionIndex: Number(a.option_index),
      text: a.text || '',
      answeredAt: Number(a.answered_at) || Date.now(),
      responseMs: Number(a.response_ms) || 0,
    };
  }

  const regs = (registrations || []).map((g) => ({
    id: g.id,
    teamName: g.team_name,
    captainName: g.captain_name,
    contact: g.contact,
    note: g.note || '',
    adminNote: g.admin_note || '',
    status: g.status || 'pending',
    createdAt: Number(g.created_at) || Date.now(),
  }));

  const eventRow = (settings || []).find((s) => s.key === 'event');
  const eventConfig = eventRow && eventRow.value ? eventRow.value : null;

  const resultsRow = (settings || []).find((s) => s.key === 'results');
  const results = resultsRow && Array.isArray(resultsRow.value) ? resultsRow.value : null;

  return { rooms: map, registrations: regs, eventConfig, results };
}

// ---------- Room sync ----------

async function syncRoomToSupabase(room) {
  if (!configured || !room) return;
  await rest('quiz_rooms?on_conflict=code', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: {
      code: room.code,
      name: room.name || '',
      status: room.status || 'lobby',
      question_time_sec: Number(room.questionTimeSec) || 7,
      question_time_overrides: room.questionTimeOverrides || {},
      viewer_access: room.viewerAccess || 'public',
      viewer_code: room.viewerCode || null,
      current_index: typeof room.currentIndex === 'number' ? room.currentIndex : -1,
      question_phase: room.questionPhase || 'idle',
      question_started_at: room.questionStartedAt || null,
      question_deadline: room.questionDeadline || null,
      locked_at: room.lockedAt || null,
      created_at: room.createdAt || Date.now(),
      started_at: room.startedAt || null,
      finished_at: room.finishedAt || null,
      expected_teams: Array.isArray(room.expectedTeams) ? room.expectedTeams : [],
      code_expires_at: room.codeExpiresAt || null,
      archived: !!room.archived,
      updated_at: new Date().toISOString(),
    },
  });

  if (Array.isArray(room.questions)) {
    const keepIds = new Set(room.questions.map((q) => q.id));
    if (keepIds.size === 0) {
      await rest(`quiz_questions?room_code=eq.${encodeURIComponent(room.code)}`, { method: 'DELETE' });
    } else {
      const existing = await rest(`quiz_questions?room_code=eq.${encodeURIComponent(room.code)}&select=id`);
      const stale = (existing || []).filter((e) => !keepIds.has(e.id));
      for (const s of stale) {
        await rest(`quiz_questions?room_code=eq.${encodeURIComponent(room.code)}&id=eq.${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      }
      await rest('quiz_questions?on_conflict=room_code,id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: room.questions.map((q) => ({
          id: q.id,
          room_code: room.code,
          number: q.number,
          round_idx: q.round || 0,
          round_name: q.roundName || 'Admin Questions',
          q: q.q,
          options: q.options || [],
          correct_index: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
          answer: q.answer || '',
          is_custom: !!q.isCustom,
          time_override_sec: q.timeOverrideSec || null,
        })),
      });
    }
  }

  if (Array.isArray(room.teams) && room.teams.length) {
    await rest('quiz_teams?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: room.teams.map((t) => ({
        id: t.id,
        room_code: room.code,
        name: t.name,
        token: t.token,
        joined_at: t.joinedAt || Date.now(),
        overrides: t.overrides || {},
      })),
    });

    const ansRows = [];
    for (const t of room.teams) {
      for (const [qid, a] of Object.entries(t.answers || {})) {
        if (a && typeof a === 'object' && Number.isInteger(a.optionIndex)) {
          ansRows.push({
            room_code: room.code,
            team_id: t.id,
            question_id: qid,
            option_index: a.optionIndex,
            text: a.text || '',
            answered_at: a.answeredAt || Date.now(),
            response_ms: a.responseMs || 0,
          });
        }
      }
    }
    if (ansRows.length) {
      await rest('quiz_answers?on_conflict=team_id,question_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: ansRows,
      });
    }
  }
}

async function deleteRoomFromSupabase(code) {
  if (!configured) return;
  await rest(`quiz_rooms?code=eq.${encodeURIComponent(code)}`, { method: 'DELETE' });
}

// ---------- Registration sync ----------

async function syncRegistrationToSupabase(reg) {
  if (!configured || !reg) return;
  await rest('quiz_registrations?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: {
      id: reg.id,
      team_name: reg.teamName,
      captain_name: reg.captainName,
      contact: reg.contact,
      note: reg.note || '',
      admin_note: reg.adminNote || '',
      status: reg.status || 'pending',
      created_at: reg.createdAt || Date.now(),
    },
  });
}

async function deleteRegistrationFromSupabase(id) {
  if (!configured) return;
  await rest(`quiz_registrations?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---------- Event settings sync ----------

async function syncEventSettingToSupabase(eventConfig) {
  if (!configured || !eventConfig) return;
  await rest('quiz_settings?on_conflict=key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: { key: 'event', value: eventConfig, updated_at: new Date().toISOString() },
  });
}

// Results (Quiz / Speech / Naat / ...) live in quiz_settings under 'results'
// as a JSON array — no extra table needed.
async function syncResultsToSupabase(results) {
  if (!configured) return;
  await rest('quiz_settings?on_conflict=key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: { key: 'results', value: Array.isArray(results) ? results : [], updated_at: new Date().toISOString() },
  });
}

// ---------- Viewer sync ----------

async function upsertViewer(viewer) {
  if (!configured || !viewer) return;
  await rest('quiz_viewers?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: {
      id: viewer.id,
      room_code: viewer.roomCode,
      display_name: viewer.displayName || 'Anonymous',
      token: viewer.token,
      joined_at: viewer.joinedAt || Date.now(),
      last_seen_at: viewer.lastSeenAt || Date.now(),
      ip_hash: viewer.ipHash || null,
      user_agent_hint: viewer.userAgentHint || null,
    },
  }).catch(() => {});
}

async function touchViewer(token) {
  if (!configured) return;
  await rest(`quiz_viewers?token=eq.${encodeURIComponent(token)}`, {
    method: 'PATCH',
    body: { last_seen_at: Date.now() },
  }).catch(() => {});
}

async function getViewersForRoom(roomCode) {
  if (!configured) return [];
  const cutoff = Date.now() - 2 * 60 * 60 * 1000; // 2 hours
  try {
    return await rest(
      `quiz_viewers?room_code=eq.${encodeURIComponent(roomCode)}&last_seen_at=gt.${cutoff}&order=joined_at.asc`
    ) || [];
  } catch { return []; }
}

async function pruneViewers(roomCode) {
  if (!configured) return;
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  await rest(
    `quiz_viewers?room_code=eq.${encodeURIComponent(roomCode)}&last_seen_at=lt.${cutoff}`,
    { method: 'DELETE' }
  ).catch(() => {});
}

// ---------- Question bank sync ----------

async function syncBankQuestionToSupabase(q) {
  if (!configured || !q) return;
  await rest('quiz_question_bank?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: {
      id: q.id,
      round_name: q.roundName || 'General',
      q: q.q,
      options: q.options,
      correct_index: q.correctIndex,
      answer: q.answer,
      tags: q.tags || [],
      difficulty: q.difficulty || 'medium',
      source: q.source || 'manual',
      created_at: q.createdAt || Date.now(),
      updated_at: Date.now(),
    },
  });
}

async function deleteBankQuestionFromSupabase(id) {
  if (!configured) return;
  await rest(`quiz_question_bank?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
}

async function loadBankFromSupabase() {
  if (!configured) return [];
  try {
    return await rest('quiz_question_bank?select=*&order=created_at.desc') || [];
  } catch { return []; }
}

// ---------- Bulk sync ----------

async function syncAllRooms(roomsObj, registrations, eventConfig, results) {
  if (!configured) return 0;
  const list = Object.values(roomsObj || {});
  for (const room of list) await syncRoomToSupabase(room);
  for (const reg of registrations || []) await syncRegistrationToSupabase(reg);
  if (eventConfig) await syncEventSettingToSupabase(eventConfig);
  if (Array.isArray(results)) await syncResultsToSupabase(results);
  return list.length;
}

// ---------- Seed question bank from questions.json ----------
// Called once on boot if SUPABASE_SEED_BANK=true and bank is empty.

async function seedBankFromQuestions(questions) {
  if (!configured || !questions || !questions.length) return 0;
  try {
    const existing = await rest('quiz_question_bank?select=id&source=eq.questions_json&limit=1');
    if (existing && existing.length > 0) return 0; // already seeded
  } catch { return 0; }

  const rows = questions.map((q) => ({
    id: 'bank_' + q.id,
    round_name: q.roundName || 'General',
    q: q.q,
    options: q.options || [],
    correct_index: Number.isInteger(q.correctIndex) ? q.correctIndex : 0,
    answer: q.answer || '',
    tags: [q.roundName || 'General'],
    difficulty: 'medium',
    source: 'questions_json',
    created_at: Date.now(),
    updated_at: Date.now(),
  }));

  await rest('quiz_question_bank?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: rows,
  });
  return rows.length;
}

module.exports = {
  configured,
  useAuth: USE_SUPABASE_AUTH,
  checkConnection,
  verifyAdminAuth,
  loadStateFromSupabase,
  syncRoomToSupabase,
  deleteRoomFromSupabase,
  syncRegistrationToSupabase,
  deleteRegistrationFromSupabase,
  syncEventSettingToSupabase,
  syncResultsToSupabase,
  syncAllRooms,
  // Admin sessions
  saveAdminSession,
  touchAdminSession,
  deleteAdminSession,
  loadAdminSessions,
  pruneAdminSessions,
  // Viewers
  upsertViewer,
  touchViewer,
  getViewersForRoom,
  pruneViewers,
  // Question bank
  syncBankQuestionToSupabase,
  deleteBankQuestionFromSupabase,
  loadBankFromSupabase,
  seedBankFromQuestions,
};
