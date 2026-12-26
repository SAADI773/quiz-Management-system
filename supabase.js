'use strict';
// Zero-dependency Supabase PostgREST & Auth adapter using Node 18+ fetch.
// Keeps SUPABASE_SERVICE_ROLE_KEY strictly on the server.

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

async function checkConnection() {
  if (!configured) {
    return {
      configured: false,
      connected: false,
      mode: 'local-json',
      useAuth: USE_SUPABASE_AUTH,
      message: 'Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to .env and run supabase/schema.sql.',
    };
  }
  try {
    await rest('quiz_rooms?select=code&limit=1');
    return {
      configured: true,
      connected: true,
      mode: 'supabase',
      url: SUPABASE_URL,
      useAuth: USE_SUPABASE_AUTH,
      message: 'Connected to Supabase Postgres.',
    };
  } catch (e) {
    return {
      configured: true,
      connected: false,
      mode: 'local-fallback',
      url: SUPABASE_URL,
      useAuth: USE_SUPABASE_AUTH,
      message: `Supabase unreachable or schema missing: ${e.message}`,
    };
  }
}

async function loadStateFromSupabase() {
  if (!configured) return null;
  const [rooms, questions, teams, answers, registrations, settings] = await Promise.all([
    rest('quiz_rooms?select=*&order=created_at.desc'),
    rest('quiz_questions?select=*&order=number.asc'),
    rest('quiz_teams?select=*&order=joined_at.asc'),
    rest('quiz_answers?select=*'),
    rest('quiz_registrations?select=*&order=created_at.desc').catch(() => []),
    rest('quiz_settings?select=*').catch(() => []),
  ]);

  const map = {};
  for (const r of rooms || []) {
    map[r.code] = {
      code: r.code,
      name: r.name || '',
      status: r.status || 'lobby',
      questionTimeSec: Number(r.question_time_sec) || 7,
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
    status: g.status || 'pending',
    createdAt: Number(g.created_at) || Date.now(),
  }));

  const eventRow = (settings || []).find((s) => s.key === 'event');
  const eventConfig = eventRow && eventRow.value ? eventRow.value : null;

  return { rooms: map, registrations: regs, eventConfig };
}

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
      status: reg.status || 'pending',
      created_at: reg.createdAt || Date.now(),
    },
  });
}

async function deleteRegistrationFromSupabase(id) {
  if (!configured) return;
  await rest(`quiz_registrations?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
}

async function syncEventSettingToSupabase(eventConfig) {
  if (!configured || !eventConfig) return;
  await rest('quiz_settings?on_conflict=key', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: { key: 'event', value: eventConfig, updated_at: new Date().toISOString() },
  });
}

async function syncAllRooms(roomsObj, registrations, eventConfig) {
  if (!configured) return 0;
  const list = Object.values(roomsObj || {});
  for (const room of list) await syncRoomToSupabase(room);
  for (const reg of registrations || []) await syncRegistrationToSupabase(reg);
  if (eventConfig) await syncEventSettingToSupabase(eventConfig);
  return list.length;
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
  syncAllRooms,
};
