'use strict';
// Comprehensive automated test suite for QuizArena (run with `npm test`).
// Uses an isolated port and temporary DATA_DIR so live state/Supabase are never touched.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET_ROUTE = 'test-secret-console-99';
const ADMIN_EMAIL = 'testadmin@example.com';
const ADMIN_PASSWORD = 'TestPassword123!';

function logPass(name) { console.log(`  PASS  ${name}`); }

async function req(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body != null && method !== 'GET' && method !== 'HEAD' ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = text;
  try { json = JSON.parse(text); } catch { /* plain text or HTML */ }
  return { status: res.status, body: json, text };
}

async function waitForServer(timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await req('GET', '/api/health');
      if (r.status === 200) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Server did not start in time');
}

async function run() {
  console.log('Running QuizArena automated test suite...\n');

  // 1. Static checks: questions.json integrity & zero leaked secrets in public/committed files
  const qBank = JSON.parse(fs.readFileSync(path.join(ROOT, 'questions.json'), 'utf8'));
  let qCount = 0;
  qBank.rounds.forEach((r, ri) => {
    r.questions.forEach((q, qi) => {
      qCount++;
      assert.strictEqual(Array.isArray(q.options) && q.options.length === 4, true, `R${ri + 1}Q${qi + 1} must have 4 options`);
      assert.strictEqual(q.options[q.correctIndex], q.answer, `R${ri + 1}Q${qi + 1} correctIndex mismatch`);
    });
  });
  assert.strictEqual(qCount, 50, 'Expected 50 default questions');
  logPass('questions.json has 50 valid 4-option MCQs with accurate correctIndex');

  for (const f of ['public/index.html', 'public/style.css', 'public/app.js']) {
    const content = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const forbidden of ['saad@gmail.com', '12345SaadCode', 'saad-console-94k7', '#admin', 'sb_secret_']) {
      assert.strictEqual(content.includes(forbidden), false, `Secret/admin leak in ${f}: ${forbidden}`);
    }
  }
  JSON.parse(fs.readFileSync(path.join(ROOT, 'railway.json'), 'utf8'));
  logPass('Public files contain zero leaked secrets/admin paths & railway.json is valid');

  // Start isolated server (seed one pre-expired 1-min passcode room to test HTTP 410 expiry)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-suite-'));
  fs.writeFileSync(path.join(tmpDir, 'state.json'), JSON.stringify({
    rooms: {
      EXPD99: {
        code: 'EXPD99',
        name: 'Expired Code Test',
        status: 'lobby',
        questionTimeSec: 7,
        currentIndex: -1,
        questionPhase: 'idle',
        expectedTeams: ['Alpha', 'Beta'],
        codeExpiresAt: Date.now() - 5000,
        createdAt: Date.now() - 65000,
        questions: [],
        teams: [],
      },
    },
    registrations: [],
    eventConfig: { startAt: '2026-12-28T10:00:00+05:00', forceUnlock: false },
  }));
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: tmpDir,
      ADMIN_ROUTE: SECRET_ROUTE,
      ADMIN_EMAIL,
      ADMIN_PASSWORD,
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      EVENT_START_AT: '2026-12-28T10:00:00+05:00',
    },
    stdio: 'pipe',
  });

  try {
    await waitForServer();

    // 2. Health check & Public info
    const health = await req('GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.body.ok, true);
    logPass('GET /api/health returns 200 ok');

    const info = await req('GET', '/api/info');
    assert.strictEqual(info.status, 200);
    assert.strictEqual(info.body.totalQuestions, 50);
    assert.strictEqual(info.body.defaultQuestionTimeSec, 7);
    assert.strictEqual(info.body.event.startAt, '2026-12-28T10:00:00+05:00');
    assert.strictEqual(info.text.includes(SECRET_ROUTE), false);
    logPass('GET /api/info exposes event countdown & 50 MCQs with zero secrets');

    // 3. Hidden admin route protection
    const pubHtml = await req('GET', '/');
    assert.strictEqual(pubHtml.status, 200);
    assert.strictEqual(pubHtml.text.includes('__ADMIN_PORTAL__'), false);
    assert.strictEqual(pubHtml.text.includes(SECRET_ROUTE), false);

    const admin404 = await req('GET', '/admin');
    assert.strictEqual(admin404.status, 404);

    const secretHtml = await req('GET', '/' + SECRET_ROUTE);
    assert.strictEqual(secretHtml.status, 200);
    assert.strictEqual(secretHtml.text.includes('__ADMIN_PORTAL__=true'), true);
    logPass('Hidden admin route returns 404 on /admin, clean HTML on /, portal on secret path');

    // 4. Admin login validation
    const badEmail = await req('POST', '/api/admin/login', { email: 'wrong@example.com', password: ADMIN_PASSWORD });
    assert.strictEqual(badEmail.status, 401);
    const badPw = await req('POST', '/api/admin/login', { email: ADMIN_EMAIL, password: 'wrong' });
    assert.strictEqual(badPw.status, 401);
    const login = await req('POST', '/api/admin/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    assert.strictEqual(login.status, 200);
    assert.ok(login.body.token);
    const adminToken = login.body.token;
    logPass('Admin email + password login rejects invalid creds & accepts valid creds');

    // 5. Public Team Registration Request -> Admin Approve/Reject/Delete
    const regBad = await req('POST', '/api/register-request', { teamName: 'A', captainName: 'Ali', contact: '03001234567' });
    assert.strictEqual(regBad.status, 400);
    const reg1 = await req('POST', '/api/register-request', { teamName: 'Falcons', captainName: 'Ali Khan', contact: 'ali@example.com', note: 'CS Dept' });
    assert.strictEqual(reg1.status, 201);
    const regDup = await req('POST', '/api/register-request', { teamName: 'falcons', captainName: 'Other', contact: 'other@example.com' });
    assert.strictEqual(regDup.status, 409);
    const reg2 = await req('POST', '/api/register-request', { teamName: 'Titans', captainName: 'Sara Ahmed', contact: '03009876543' });
    assert.strictEqual(reg2.status, 201);

    const regList = await req('GET', '/api/admin/registrations', null, adminToken);
    assert.strictEqual(regList.status, 200);
    assert.strictEqual(regList.body.registrations.length, 2);

    const appr = await req('POST', `/api/admin/registrations/${reg1.body.registration.id}/status`, { status: 'approved' }, adminToken);
    assert.strictEqual(appr.status, 200);
    assert.strictEqual(appr.body.registration.status, 'approved');
    logPass('User team registration request & admin review flow works cleanly');

    // 6. Event blur-lock / unlock toggle
    const evUnlock = await req('POST', '/api/admin/event', { forceUnlock: true }, adminToken);
    assert.strictEqual(evUnlock.status, 200);
    assert.strictEqual(evUnlock.body.unlocked, true);
    const evLock = await req('POST', '/api/admin/event', { forceUnlock: false }, adminToken);
    assert.strictEqual(evLock.status, 200);
    assert.strictEqual(evLock.body.forceUnlock, false);
    logPass('Event unlock / blur-lock admin override works');

    // 7. Admin pre-registers 2 teams -> 1-minute code check + wrong name rejection + regenerate code
    const badPair = await req('POST', '/api/admin/rooms', { team1Name: 'Falcons', team2Name: 'Falcons' }, adminToken);
    assert.strictEqual(badPair.status, 400);

    const roomRes = await req('POST', '/api/admin/rooms', {
      name: '28 Dec Match 1',
      team1Name: 'Falcons',
      team2Name: 'Titans',
      questionTimeSec: 7,
      mode: 'custom',
    }, adminToken);
    assert.strictEqual(roomRes.status, 200);
    let code = roomRes.body.code;
    assert.strictEqual(roomRes.body.expectedTeams.length, 2);
    const ttlMs = roomRes.body.codeExpiresAt - roomRes.body.serverNow;
    assert.ok(ttlMs > 55000 && ttlMs <= 61000, `Expected ~60s expiry, got ${ttlMs}ms`);

    const intruder = await req('POST', '/api/join', { code, teamName: 'Intruders' });
    assert.strictEqual(intruder.status, 403);

    // Regenerate 1-min code
    const regen = await req('POST', `/api/admin/rooms/${code}/regenerate-code`, {}, adminToken);
    assert.strictEqual(regen.status, 200);
    assert.ok(regen.body.code);
    code = regen.body.code;

    // Add 2 custom 4-option MCQs
    await req('POST', `/api/admin/rooms/${code}/questions`, {
      q: 'What is 5 + 7?', options: ['10', '11', '12', '13'], correctIndex: 2, roundName: 'Rapid Fire',
    }, adminToken);
    await req('POST', `/api/admin/rooms/${code}/questions`, {
      q: 'Capital of Pakistan?', options: ['Lahore', 'Karachi', 'Islamabad', 'Quetta'], correctIndex: 2, roundName: 'Rapid Fire',
    }, adminToken);

    // Both registered teams join within 1 minute
    const t1 = (await req('POST', '/api/join', { code, teamName: 'Falcons' })).body.token;
    const t2 = (await req('POST', '/api/join', { code, teamName: 'Titans' })).body.token;
    assert.ok(t1 && t2);
    logPass('Pre-registered 2-team 1-minute code check, intruder block & code regeneration pass');

    // 8. Live 7s MCQ flow: hidden correctIndex, auto-lock on dual answer, override & finish
    const start = await req('POST', `/api/admin/rooms/${code}/start`, {}, adminToken);
    assert.strictEqual(start.status, 200);

    const st1 = (await req('GET', '/api/team/state', null, t1)).body;
    assert.strictEqual(st1.room.questionTimeSec, 7);
    assert.strictEqual(st1.room.questionPhase, 'active');
    assert.strictEqual(st1.currentQuestion.correctIndex, null, 'correctIndex MUST be hidden while active');

    const q1Id = st1.currentQuestion.id;
    await req('POST', '/api/team/answer', { questionId: q1Id, optionIndex: 2 }, t1); // right
    const lock = await req('POST', '/api/team/answer', { questionId: q1Id, optionIndex: 0 }, t2); // wrong
    assert.strictEqual(lock.body.state.room.questionPhase, 'review', 'Auto-lock expected after both answer');
    assert.strictEqual(lock.body.state.currentQuestion.correctIndex, 2);

    await req('POST', `/api/admin/rooms/${code}/next`, {}, adminToken);
    const st2 = (await req('GET', '/api/team/state', null, t1)).body;
    assert.strictEqual(st2.currentQuestion.number, 2);
    assert.strictEqual(st2.room.questionPhase, 'active');
    assert.strictEqual(st2.currentQuestion.correctIndex, null);

    await req('POST', '/api/team/answer', { questionId: st2.currentQuestion.id, optionIndex: 2 }, t1); // right
    await req('POST', '/api/team/answer', { questionId: st2.currentQuestion.id, optionIndex: 2 }, t2); // right
    await req('POST', `/api/admin/rooms/${code}/end`, {}, adminToken);

    const fin = (await req('GET', `/api/admin/rooms/${code}`, null, adminToken)).body;
    assert.strictEqual(fin.room.status, 'finished');
    assert.strictEqual(fin.teams.find((t) => t.name === 'Falcons').score, 2);
    assert.strictEqual(fin.teams.find((t) => t.name === 'Titans').score, 1);
    logPass('Full live 7s 4-option MCQ match, auto-lock, scoring (2-1) & end flow pass');

    // 9. Verify real expired 1-minute code returns HTTP 410 Gone
    const expiredJoin = await req('POST', '/api/join', { code: 'EXPD99', teamName: 'Alpha' });
    assert.strictEqual(expiredJoin.status, 410, `Expected 410 for expired code, got ${expiredJoin.status}`);
    // Regenerating refreshes the 1-min window and allows joining
    const rev = await req('POST', '/api/admin/rooms/EXPD99/regenerate-code', {}, adminToken);
    assert.strictEqual(rev.status, 200);
    const revJoin = await req('POST', '/api/join', { code: rev.body.code, teamName: 'Alpha' });
    assert.strictEqual(revJoin.status, 200);

    // Clean up registrations delete test
    const delReg = await req('DELETE', `/api/admin/registrations/${reg2.body.registration.id}`, null, adminToken);
    assert.strictEqual(delReg.status, 200);
    logPass('Expired 1-min code returns HTTP 410, regenerate restores access & delete works');

    console.log('\nALL TESTS PASSED (9/9 groups)');
  } finally {
    srv.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((e) => {
  console.error('\nTEST SUITE FAILED:', e);
  process.exit(1);
});
