const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { startServer, makeUser } = require('./helpers');
const ai = require('../server/ai/service');
const pii = require('../server/ai/pii');
const db = require('../server/core/db');
const auth = require('../server/core/auth');
const { getSetting, setSetting } = require('../server/core/settings');
const { setSecret } = require('../server/core/secrets');

let server, req, scopes, restoreCalls;
const createScope = pii.createRequestScope;
const notes = '환자명: 홍가람\n차트번호: aB-00017\n다음 근무자에게 확인 요청을 전달합니다.';
const input = { title: '가짜 운영회의', notes };
const tokens = (body) => [...new Set(body.match(/\[\[DXP:[a-f0-9]{48}:(?:NAME|CHART):[1-9]\d*\]\]/g) || [])];
const jsonReply = (body) => JSON.stringify({ summary: tokens(body).slice(0, 2).join(' '), decisions: [], actionItems: [] });
const response = (text) => new Response(JSON.stringify({ choices: [{ message: { content: text } }], usage: {} }));
const bounded = (promise) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Expected lifecycle event did not arrive')), 5000);
  promise.then(resolve, reject).finally(() => clearTimeout(timer));
});

beforeEach(async () => {
  server = await startServer({ demo: true });
  const row = db.get("SELECT * FROM users WHERE username='admin'");
  req = { headers: { cookie: server.admin.cookie }, user: { ...auth.publicUser(row), level: 3 } };
  ai.saveAiSettings({ ...ai.getAiSettings(), provider: 'openai', piiMode: 'mask', monthlyBudgetKrw: 0 });
  setSecret('ai_key_openai', 'fake-lifecycle-key');
  scopes = [];
  restoreCalls = 0;
  pii.createRequestScope = (...args) => {
    const scope = createScope(...args);
    scopes.push(scope);
    return {
      ...scope,
      restoreValidated(...values) { restoreCalls++; return scope.restoreValidated(...values); },
    };
  };
});
afterEach(async () => {
  pii.createRequestScope = createScope;
  for (const scope of scopes) {
    assert.throws(() => scope.sanitize('closed'), pii.PrivacyError);
    assert.deepEqual(scope.info().findings, []);
  }
  const usage = JSON.stringify(db.all('SELECT * FROM ai_usage'));
  for (const raw of ['홍가람', 'aB-00017', 'DXP:', notes]) assert.equal(usage.includes(raw), false);
  await server.close();
});

function deferred() {
  const start = Promise.withResolvers();
  const finish = Promise.withResolvers();
  return {
    started: bounded(start.promise),
    release: (text) => finish.resolve(response(text)),
    fetchImpl: (_url, init) => {
      assert.equal(init.body.includes('홍가람'), false);
      assert.equal(init.body.includes('aB-00017'), false);
      assert.ok(tokens(init.body).length >= 2);
      start.resolve(init);
      return finish.promise; // Deliberately ignores abort: late completion must still be discarded.
    },
  };
}

function sessionId() {
  return auth.sha256(auth.parseCookies(req.headers.cookie)[auth.cookieName()]);
}

for (const [name, mutate] of [
  ['logout', async () => { assert.equal((await server.admin.post('/api/auth/logout')).status, 200); }],
  ['deleted session', () => db.run('DELETE FROM sessions WHERE id=?', sessionId())],
  ['idle expiry', () => db.run("UPDATE sessions SET last_seen_at='2000-01-01T00:00:00Z' WHERE id=?", sessionId())],
  ['absolute expiry', () => db.run("UPDATE sessions SET created_at='2000-01-01T00:00:00Z' WHERE id=?", sessionId())],
  ['deactivated user', () => db.run("UPDATE users SET status='inactive' WHERE id=?", req.user.id)],
  ['role changed but still feature-capable', () => db.run("UPDATE users SET role='manager' WHERE id=?", req.user.id)],
  ['password change required', () => db.run('UPDATE users SET must_change_password=1 WHERE id=?', req.user.id)],
  ['capability disabled', () => setSetting('profile', { ...getSetting('profile'), features: { documents: false } })],
  ['other capability changed', () => setSetting('profile', { ...getSetting('profile'), features: { expenses: false } })],
  ['clinic changed', () => setSetting('clinic', { ...getSetting('clinic'), name: '바뀐 가짜 병원' })],
  ['due policy changed', () => setSetting('clinic', { ...getSetting('clinic'), minutesDue: { version: 2, weekEndsOn: 5, monthEnd: null } })],
]) {
  test(`in-flight ${name} rejects before restore despite stale req.user`, async () => {
    const gate = deferred();
    const pending = ai.runFeature('docs.minutes', input, req, { fetchImpl: gate.fetchImpl });
    const rejected = assert.rejects(pending, (e) => [401, 403, 409].includes(e.status));
    const started = await gate.started;
    await mutate();
    gate.release(jsonReply(started.body));
    await bounded(rejected);
    assert.equal(restoreCalls, 0);
    assert.equal(db.get("SELECT COUNT(*) AS n FROM ai_usage WHERE status='ok'").n, 0);
  });
  test(`returned result rejects ${name} before manual apply`, async () => {
    const result = await ai.runFeature('docs.minutes', input, req, { fetchImpl: async (_url, init) => response(jsonReply(init.body)) });
    await mutate();
    await assert.rejects(ai.revalidateResult('docs.minutes', input, result.assertion, req), (e) => [401, 403, 409].includes(e.status));
    assert.equal(restoreCalls, 1);
  });
}

test('direct callers cannot authenticate with forged req.user or client versions', async () => {
  await assert.rejects(ai.runFeature('docs.minutes', { ...input, version: 'trusted' }, { user: req.user }), { status: 401 });
  assert.equal(scopes.length, 0);
});

test('assertion expiry and current instance identity invalidate a returned result', async () => {
  const result = await ai.runFeature('docs.minutes', input, req, { fetchImpl: async (_url, init) => response(jsonReply(init.body)) });
  const now = Date.now;
  const config = require('../server/core/config').config;
  const instanceId = config.instanceId;
  try {
    const future = now() + 11 * 60000;
    Date.now = () => future;
    await assert.rejects(ai.revalidateResult('docs.minutes', input, result.assertion, req), { status: 409 });
    Date.now = now;
    config.instanceId = '11111111-1111-4111-8111-111111111111';
    await assert.rejects(ai.revalidateResult('docs.minutes', input, result.assertion, req), { status: 401 });
  } finally { Date.now = now; config.instanceId = instanceId; }
});

test('internal numeric digest bytes stay bound but never become outbound text', async () => {
  const feature = ai.getFeature('assistant.ask');
  const build = feature.build;
  let version = 'f4111111111111111f';
  const oldEnvelope = createScope();
  assert.throws(() => oldEnvelope.prepare({ corpusVersion: version }), pii.PrivacyError);
  feature.build = async (...args) => ({ ...await build(...args), corpusVersion: version });
  try {
    const result = await ai.runFeature('assistant.ask', { question: '인수인계 확인' }, req, { fetchImpl: async (_url, init) => {
      assert.equal(init.body.includes(version), false);
      return response('원내 안내를 확인하세요.');
    } });
    version = 'changed-internal-version';
    await assert.rejects(ai.revalidateResult('assistant.ask', { question: '인수인계 확인' }, result.assertion, req), { status: 409 });
  } finally { feature.build = build; }
});

test('actual current role, not forged req.user, gates manager-only input and source lookup', async () => {
  const { client } = await makeUser(server.admin, { username: 'staffgate', name: '가짜직원', role: 'staff' });
  await assert.rejects(ai.runFeature('expenses.categorize', { items: ['운영물품'] }, {
    user: req.user, headers: { cookie: client.cookie },
  }, { fetchImpl() { assert.fail('No provider call'); } }), { status: 403 });
  assert.equal(scopes.length, 0);
});

test('stored minutes same-timestamp edit rejects in flight without changing originals', async () => {
  const saved = await server.admin.post('/api/documents/minutes', { title: '운영 메모', meetingDate: '2026-10-18', content: notes });
  assert.equal(saved.status, 201);
  const id = saved.data.id;
  const gate = deferred();
  const pending = ai.runFeature('docs.minutes', { ...input, sourceId: id }, req, { fetchImpl: gate.fetchImpl });
  const rejected = assert.rejects(pending, { status: 409 });
  const started = await gate.started;
  db.run('UPDATE documents SET content=? WHERE id=?', notes + '\n추가 확인', id);
  const expected = db.get('SELECT * FROM documents WHERE id=?', id);
  gate.release(jsonReply(started.body));
  await bounded(rejected);
  assert.deepEqual(db.get('SELECT * FROM documents WHERE id=?', id), expected);
  assert.equal(restoreCalls, 0);
});

test('board deletion and document edit permission changes invalidate returned results', async () => {
  const saved = await server.admin.post('/api/board/posts', { kind: 'handover', title: '가짜 운영 메모', body: notes });
  assert.equal(saved.status, 201);
  const boardInput = { kind: 'handover', text: notes, sourceId: saved.data.id };
  const result = await ai.runFeature('board.polish', boardInput, req, { fetchImpl: async (_url, init) => response(tokens(init.body).join(' ')) });
  assert.equal((await server.admin.del(`/api/board/posts/${saved.data.id}`)).status, 200);
  await assert.rejects(ai.revalidateResult('board.polish', boardInput, result.assertion, req), { status: 404 });
  const { client, id } = await makeUser(server.admin, { username: 'writer', name: '가짜작성직원', role: 'staff' });
  const doc = await client.post('/api/documents/docs', { title: '가짜 안내', kind: '안내문', content: '공용 운영 안내입니다.' });
  const writerReq = { headers: { cookie: client.cookie }, user: { id, role: 'staff' } };
  const reviseInput = { mode: 'proofread', text: '공용 운영 안내입니다.', sourceId: doc.data.id };
  const revised = await ai.runFeature('docs.revise', reviseInput, writerReq, { fetchImpl: async () => response('공용 운영 안내입니다.') });
  db.run('UPDATE documents SET created_by=? WHERE id=?', req.user.id, doc.data.id);
  await assert.rejects(ai.revalidateResult('docs.revise', reviseInput, revised.assertion, writerReq), { status: 403 });
});

for (const change of ['edit', 'insert', 'delete', 'exclude']) {
  test(`assistant selection ${change} invalidates actual source snapshot`, async () => {
    const saved = await server.admin.post('/api/assistant/docs', { title: '인수인계 원칙', text: notes });
    assert.equal(saved.status, 201);
    const gate = deferred();
    const pending = ai.runFeature('assistant.ask', { question: '환자명: 홍가람 차트번호: aB-00017 인수인계 확인' }, req, { fetchImpl: gate.fetchImpl });
    const rejected = assert.rejects(pending, { status: 409 });
    const started = await gate.started;
    if (change === 'edit') db.run("UPDATE kb_chunks SET text=text || ' 변경' WHERE doc_id=?", saved.data.id);
    if (change === 'insert') {
      assert.equal((await server.admin.post('/api/assistant/docs', { title: '추가 인수인계', text: notes + '\n새 원칙' })).status, 201);
    }
    if (change === 'delete') db.run('DELETE FROM kb_docs WHERE id=?', saved.data.id);
    if (change === 'exclude') db.run('UPDATE kb_docs SET active=0 WHERE id=?', saved.data.id);
    gate.release(tokens(started.body).join(' '));
    await bounded(rejected);
    assert.equal(restoreCalls, 0);
  });
}

test('cancel clears maps before an uncooperative provider returns and ignores late data', async () => {
  const gate = deferred();
  const controller = new AbortController();
  const pending = ai.runFeature('docs.minutes', input, req, { fetchImpl: gate.fetchImpl, signal: controller.signal });
  const rejected = assert.rejects(pending, (e) => e.status === 502 && e.extra.kind === 'cancelled');
  const started = await gate.started;
  const aborted = once(started.signal, 'abort');
  controller.abort();
  await bounded(aborted);
  await bounded(rejected);
  assert.equal(restoreCalls, 0);
  assert.throws(() => scopes[0].sanitize('closed'), pii.PrivacyError);
  gate.release(jsonReply(started.body));
});

test('HTTP disconnect propagates abort to provider and disposes the request map', async () => {
  const gate = deferred();
  const realFetch = globalThis.fetch;
  const cleared = Promise.withResolvers();
  pii.createRequestScope = (...args) => {
    const scope = createScope(...args);
    scopes.push(scope);
    return { ...scope, clear() { scope.clear(); cleared.resolve(); } };
  };
  globalThis.fetch = (url, init) => String(url).startsWith('https://api.openai.com/') ? gate.fetchImpl(url, init) : realFetch(url, init);
  try {
    const request = http.request(server.base + '/api/ai/run', {
      method: 'POST', headers: { cookie: server.admin.cookie, 'x-csrf-token': server.admin.csrf, 'content-type': 'application/json' },
    });
    request.on('error', () => {});
    request.end(JSON.stringify({ feature: 'docs.minutes', input }));
    const started = await gate.started;
    const aborted = once(started.signal, 'abort');
    request.destroy();
    await bounded(aborted);
    await bounded(cleared.promise);
    assert.throws(() => scopes[0].sanitize('closed'), pii.PrivacyError);
    gate.release(jsonReply(started.body));
  } finally { globalThis.fetch = realFetch; }
});

for (const [name, output] of [
  ['malformed JSON', () => '{"summary":"ok",'],
  ['wrong domain shape', () => '{"summary":17,"decisions":[],"actionItems":[]}'],
  ['missing fields', () => '{}'],
  ['foreign alias in ignored field', () => JSON.stringify({ summary: 'ok', decisions: [], actionItems: [], ignored: '[[DXP:' + 'f'.repeat(48) + ':NAME:999]]' })],
  ['partial alias outside fenced JSON', () => '[[DXP:broken\n```json\n{"summary":"ok","decisions":[],"actionItems":[]}\n```'],
  ['reserved marker', () => '{"summary":"DXP:reserved","decisions":[],"actionItems":[]}'],
  ['valid alias used as object key', (body) => JSON.stringify({ summary: 'ok', decisions: [], actionItems: [], [tokens(body)[0]]: 'hidden' })],
  ['altered alias', (body) => jsonReply(body).replace('DXP:', 'dxp:')],
]) {
  test(`entire structured response rejects ${name}`, async () => {
    await assert.rejects(ai.runFeature('docs.minutes', input, req, {
      fetchImpl: async (_url, init) => response(output(init.body)),
    }), { status: 422 });
    assert.equal(db.get("SELECT COUNT(*) AS n FROM ai_usage WHERE status='ok'").n, 0);
  });
}

test('real serializer restores exact repeated values once; assertion retains no source or map', async () => {
  const result = await ai.runFeature('docs.minutes', input, req, {
    fetchImpl: async (_url, init) => {
      assert.equal(init.body.includes('홍가람'), false);
      const [name, chart] = tokens(init.body);
      return response('설명\n```json\n' + JSON.stringify({
        summary: `${name} ${chart} ${name}`, decisions: [chart], actionItems: [],
        ignored: { value: name, number: 0, bool: false, nil: null },
      }) + '\n```\n끝');
    },
  });
  assert.equal(restoreCalls, 1);
  assert.equal(result.data.summary, '홍가람 aB-00017 홍가람');
  assert.deepEqual(result.data.decisions, ['aB-00017']);
  assert.deepEqual(result.data.ignored, { value: '홍가람', number: 0, bool: false, nil: null });
  assert.equal(JSON.stringify(result).includes('DXP:'), false);
  const assertion = Buffer.from(result.assertion.split('.')[0], 'base64url').toString();
  assert.equal(assertion.includes('홍가람'), false);
  assert.equal(assertion.includes('aB-00017'), false);
  const before = db.all('SELECT * FROM documents');
  const employees = db.all('SELECT * FROM users');
  assert.deepEqual(await ai.revalidateResult('docs.minutes', input, result.assertion, req), { ok: true });
  assert.deepEqual(db.all('SELECT * FROM documents'), before);
  assert.deepEqual(db.all('SELECT * FROM users'), employees);
  assert.equal(restoreCalls, 1);
});

test('P5: 기한 wire를 한 번 복원한 뒤 원래 정책으로 정규화하고 확장 속성을 보존한다', async () => {
  setSetting('clinic', { ...getSetting('clinic'), minutesDue: { version: 3, weekEndsOn: 5, monthEnd: null } });
  const requestInput = { ...input, date: '2026-10-18', notes: notes + '\n이번 주 소모품 확인' };
  const result = await ai.runFeature('docs.minutes', requestInput, req, { fetchImpl: async (_url, init) => response(JSON.stringify({
    summary: tokens(init.body).join(' '), decisions: [], extension: { value: tokens(init.body)[0] },
    actionItems: [{ task: '소모품 확인', owner: '담당자', dueKind: 'this_week', dueText: '이번 주' }],
  })) });
  assert.equal(restoreCalls, 1);
  assert.equal(result.data.extension.value, '홍가람');
  assert.deepEqual(result.data.actionItems[0], { task: '소모품 확인', owner: '담당자', done: false,
    dueKind: 'this_week', dueText: '이번 주', baseDate: '2026-10-18', timeZone: 'Asia/Seoul',
    policyVersion: 3, calculatedDate: '2026-10-23', manualDate: null, due: '2026-10-23' });
  await server.admin.put('/api/admin/clinic', { name: '가상병원', minutesDue: { weekEndsOn: 6 } });
  await assert.rejects(ai.revalidateResult('docs.minutes', requestInput, result.assertion, req), { status: 409 });
});

test('P5: 회의 담당자의 가명 토큰 길이를 실제 이름의 필드 길이로 오인하지 않는다', async () => {
  const result = await ai.runFeature('docs.minutes', input, req, { fetchImpl: async (_url, init) => response(JSON.stringify({
    summary: '가상 운영 확인', decisions: [], actionItems: [
      { task: '가상 물품 확인', owner: tokens(init.body)[0], dueKind: 'undecided', dueText: '' },
    ],
  })) });
  assert.equal(result.data.actionItems[0].owner, '홍가람');
  assert.equal(restoreCalls, 1);
});

for (const dueKind of ['date', 'undecided']) test('회의록의 실제 공급자 경로도 한국어 월·일 원표현을 복원 뒤 같은 날짜로 정규화한다 ' + dueKind, async () => {
  for (const text of ['11월 15일', '11월 15일까지', '11.15', '11/15']) {
    const requestInput = { ...input, date: '2026-11-16', notes: notes + `\n침구실 점검표를 ${text} 준비` };
    const result = await ai.runFeature('docs.minutes', requestInput, req, {
      fetchImpl: async (_url, init) => response(JSON.stringify({
        summary: tokens(init.body).join(' '), decisions: [],
        actionItems: [{ task: '침구실 점검표 준비', owner: '', dueKind, dueText: text }],
      })),
    });
    assert.equal(result.demo, false);
    assert.equal(result.data.actionItems[0].due, '2027-11-15');
    assert.equal(result.data.actionItems[0].dueText, text);
    assert.equal(result.data.actionItems[0].dueKind, 'date');
  }
  assert.equal(restoreCalls, 4);
});

for (const action of [
  { task: '확인', owner: '', due: '' },
  { task: '확인', owner: '', dueKind: 'next_week', dueText: '' },
  { task: '확인', owner: '', dueKind: 'asap', dueText: '', calculatedDate: '2026-10-20' },
  { task: '확인', owner: '', dueKind: 'this_week', dueText: '원문에 없는 기한' },
]) test('P5: 잘못된 기한 wire나 원문 밖 기한은 성공으로 완화하지 않는다 ' + JSON.stringify(action), async () => {
  await assert.rejects(ai.runFeature('docs.minutes', input, req, { fetchImpl: async () => response(JSON.stringify({
    summary: '확인', decisions: [], actionItems: [action],
  })) }), { status: 422 });
  assert.equal(db.get("SELECT COUNT(*) AS n FROM ai_usage WHERE status='ok'").n, 0);
});

for (const [boundary, status] of [['복원', 401], ['재개방', 409]]) test(`P5: 원출처 descriptor 비전송과 동일 자료 ${boundary} 후 ${status} 거부를 독립 검증한다`, async () => {
  const created = await server.admin.post('/api/assistant/docs', { title: '가상 통합 재고 절차', text: '가상 통합 재고는 물품을 확인하고 담당자가 기록합니다.' });
  assert.equal(created.status, 201);
  const assistant = require('../server/modules/assistant');
  const corpus = assistant.readSearchCorpus(req.user);
  const question = '가상 통합 재고 절차는 무엇인가요?';
  const sourceVersion = ai.getFeature('assistant.ask').build({ question }, { user: req.user, baseSystem: '' }).sourceVersion;
  const result = await ai.runFeature('assistant.ask', { question }, req, { fetchImpl: async (_url, init) => {
    for (const key of ['docRef', 'chunkRef', 'accessKey', 'dbGeneration', 'corpusVersion', 'sourceVersion']) assert.equal(init.body.includes(key), false, key);
    return response('물품을 확인하고 담당자가 기록합니다.');
  } });
  assert.ok(result.sources.length > 0);
  assert.ok(result.sources.every(s => s.docRef && s.chunkRef && /^[a-f0-9]{64}$/.test(s.version)));
  assert.equal(result.sources.some(s => 'accessScope' in s || 'text' in s), false);
  assert.deepEqual(await ai.revalidateResult('assistant.ask', { question }, result.assertion, req), { ok: true });
  if (boundary === '복원') {
    const sameBytes = require('node:fs').readFileSync(db.currentFile());
    require('../server/core/backup').restoreFromUpload(sameBytes);
    assert.equal(db.get('SELECT * FROM sessions WHERE id=?', sessionId()), undefined);
  } else {
    const identity = [
      db.get('SELECT * FROM sessions WHERE id=?', sessionId()),
      db.get('SELECT * FROM users WHERE id=?', req.user.id),
      getSetting('profile'), getSetting('security'), getSetting('clinic'),
    ];
    require('../server/app').init(db.currentFile());
    assert.deepEqual([
      db.get('SELECT * FROM sessions WHERE id=?', sessionId()),
      db.get('SELECT * FROM users WHERE id=?', req.user.id),
      getSetting('profile'), getSetting('security'), getSetting('clinic'),
    ], identity);
    assert.equal((await server.admin.get('/api/board/posts')).status, 200);
  }
  const reopened = assistant.readSearchCorpus(req.user);
  assert.equal(reopened.corpusVersion, corpus.corpusVersion);
  assert.notEqual(reopened.dbGeneration, corpus.dbGeneration);
  assert.deepEqual({ ...reopened, dbGeneration: corpus.dbGeneration }, corpus);
  const nextVersion = ai.getFeature('assistant.ask').build({ question }, { user: req.user, baseSystem: '' }).sourceVersion;
  assert.equal(sourceVersion.dbGeneration, corpus.dbGeneration);
  assert.equal(nextVersion.dbGeneration, reopened.dbGeneration);
  assert.deepEqual({ ...nextVersion, dbGeneration: sourceVersion.dbGeneration }, sourceVersion);
  await assert.rejects(ai.revalidateResult('assistant.ask', { question }, result.assertion, req), { status });
  assert.equal(restoreCalls, 1);
});

test('an alias from an earlier real request cannot be restored in a later request', async () => {
  let oldAlias;
  await ai.runFeature('docs.minutes', input, req, { fetchImpl: async (_url, init) => {
    oldAlias = tokens(init.body)[0];
    return response(jsonReply(init.body));
  } });
  await assert.rejects(ai.runFeature('docs.minutes', input, req, { fetchImpl: async () => response(JSON.stringify({
    summary: oldAlias, decisions: [], actionItems: [],
  })) }), { status: 422 });
});

test('a valid response may omit every alias, and raw original content remains stored', async () => {
  const saved = await server.admin.post('/api/documents/minutes', { title: '원문 보존', meetingDate: '2026-10-18', content: notes });
  const before = db.get('SELECT * FROM documents WHERE id=?', saved.data.id);
  const result = await ai.runFeature('docs.minutes', { ...input, sourceId: saved.data.id }, req, { fetchImpl: async () => response(JSON.stringify({
    summary: '인수인계를 확인합니다.', decisions: [], actionItems: [],
  })) });
  assert.equal(result.data.summary, '인수인계를 확인합니다.');
  assert.deepEqual(db.get('SELECT * FROM documents WHERE id=?', saved.data.id), before);
});

test('all structured features reject invalid JSON and domain shape instead of empty fallback', async () => {
  const cases = [
    ['docs.minutes', input],
    ['checklists.suggest', { description: '오픈 점검' }],
    ['hr.onboarding', { jobTitle: '직원' }],
    ['inventory.parseInvoice', { text: '장갑 2개 3000원' }],
    ['expenses.categorize', { items: ['가짜상점'] }],
    ['comms.review', { review: '설명이 친절했습니다.', rating: 5 }],
  ];
  for (const [key, value] of cases) {
    for (const text of ['{"broken":', '{"wrong":"shape"}']) {
      await assert.rejects(ai.runFeature(key, value, req, { fetchImpl: async () => response(text) }), { status: 422 });
    }
  }
});

test('token-safe demo clipping covers document headings, shorter prose, onboarding and messages', async () => {
  ai.saveAiSettings({ ...ai.getAiSettings(), provider: 'demo' });
  const source = '환자명: 홍가람 차트번호: aB-00017 운영 전달 확인';
  for (const [key, rawInput] of [
    ['docs.write', { kind: '내부 규정', purpose: source, points: source }],
    ['docs.revise', { mode: 'shorter', text: '- ' + source.repeat(4) }],
    ['hr.onboarding', { jobTitle: '직원', notes: source }],
    ['comms.script', { situation: source }],
    ['comms.message', { purpose: source.repeat(4), short: false }],
    ['comms.message', { text: source, short: true }],
  ]) {
    await assert.doesNotReject(async () => {
      const result = await ai.runFeature(key, rawInput, req);
      assert.equal(result.demo, true, key);
      assert.equal(result.text.includes('DXP:'), false, key);
    }, key);
  }
});

test('returned result rejects changed input, tampered assertion, different session and later source edits', async () => {
  const saved = await server.admin.post('/api/documents/minutes', { title: '저장 원문', meetingDate: '2026-10-18', content: notes });
  const requestInput = { ...input, sourceId: saved.data.id };
  const result = await ai.runFeature('docs.minutes', requestInput, req, { fetchImpl: async (_url, init) => response(jsonReply(init.body)) });
  await assert.rejects(ai.revalidateResult('docs.minutes', { ...requestInput, notes: notes + ' 편집' }, result.assertion, req), { status: 409 });
  await assert.rejects(ai.revalidateResult('docs.minutes', requestInput, result.assertion + 'x', req), { status: 409 });
  const { client, id } = await makeUser(server.admin, { username: 'other', name: '검토직원', role: 'manager' });
  await assert.rejects(ai.revalidateResult('docs.minutes', requestInput, result.assertion, { headers: { cookie: client.cookie }, user: { id, role: 'manager' } }), { status: 409 });
  db.run('UPDATE documents SET content=? WHERE id=?', notes + '\n최신', saved.data.id);
  await assert.rejects(ai.revalidateResult('docs.minutes', requestInput, result.assertion, req), { status: 409 });
});

test('returned result rejects logout and disabled capability before manual apply', async () => {
  const result = await ai.runFeature('docs.minutes', input, req, { fetchImpl: async (_url, init) => response(jsonReply(init.body)) });
  const profile = getSetting('profile');
  setSetting('profile', { ...profile, features: { documents: false } });
  await assert.rejects(ai.revalidateResult('docs.minutes', input, result.assertion, req), { status: 409 });
  setSetting('profile', profile);
  await server.admin.post('/api/auth/logout');
  await assert.rejects(ai.revalidateResult('docs.minutes', input, result.assertion, req), { status: 401 });
});

test('board, minutes and assistant demos restore named fake patient/chart without raw reselection', async () => {
  ai.saveAiSettings({ ...ai.getAiSettings(), provider: 'demo' });
  const saved = await server.admin.post('/api/assistant/docs', { title: '인수인계 확인', text: notes });
  assert.equal(saved.status, 201);
  const assistant = ai.getFeature('assistant.ask');
  const demo = assistant.demo;
  assistant.demo = (safeInput, ctx) => {
    assert.equal(JSON.stringify(ctx.built).includes('홍가람'), false);
    assert.equal(JSON.stringify(ctx.built).includes('aB-00017'), false);
    // A distinct safe snapshot marker proves the demo consumes built evidence, not DB search.
    return demo(safeInput, { ...ctx, built: { ...ctx.built, evidence: ctx.built.evidence.slice(0, 1).map((s) => ({
      ...s, text: `${tokens(s.text).join(' ')} 안전사본확인`,
    })) } });
  };
  try {
    for (const [feature, rawInput] of [
      ['board.polish', { kind: 'handover', text: notes }],
      ['docs.minutes', input],
      ['assistant.ask', { question: '홍가람 환자 인수인계 확인' }],
    ]) {
      const result = await ai.runFeature(feature, rawInput, req);
      assert.equal(result.demo, true);
      assert.ok(result.text.includes('홍가람'), feature);
      assert.ok(result.text.includes('aB-00017'), feature);
      assert.equal(result.text.includes('DXP:'), false);
      if (feature === 'assistant.ask') assert.ok(result.text.includes('안전사본확인'));
    }
  } finally { assistant.demo = demo; }
  assert.equal(restoreCalls, 3);
});
