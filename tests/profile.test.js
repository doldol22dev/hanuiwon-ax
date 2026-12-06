/*
 * 이 파일이 하는 일: 업종 설정·기존 자료 보존과 사용 기능의 공통 서버 계약을 확인합니다.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { startServer, Client, makeUser } = require('./helpers');

const dental = { configVersion: 1, industry: 'dental', configuration: 'a', features: {} };
const hanuiwon = { ...dental, industry: 'hanuiwon' };

test('P5: 서울 날짜는 호스트 시간대와 무관하게 실제 시각을 변환한다', () => {
  const time = require('../server/core/time');
  assert.equal(time.seoulDate(new Date('2026-12-31T15:00:00Z')), '2027-01-01');
  assert.equal(time.seoulDate(new Date('2026-12-31T14:59:59Z')), '2026-12-31');
});

test('P5: 신규 업종 demo/starter는 선택한 기본값을 한 번만 넣는다', async () => {
  for (const profile of [dental, hanuiwon]) for (const demo of [false, true]) {
    const s = await startServer();
    try {
      const db = require('../server/core/db');
      const settings = require('../server/core/settings');
      const pending = settings.getSetting('defaultsBootstrap');
      assert.equal(pending.state, 'pending');
      assert.ok(pending.placeholders.catalogs.expenses.length);
      assert.ok(pending.placeholders.hr.trainings.length);
      require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
      assert.deepEqual(settings.getSetting('defaultsBootstrap'), pending);
      const a = new Client(s.base);
      const setup = await a.setupAdmin({ profile, demo });
      assert.equal(setup.data.defaultsPreserved, false);
      assert.equal(setup.data.user.jobTitle, profile.industry === 'hanuiwon' ? '한의사' : '원장');
      assert.equal(settings.getSetting('defaultsBootstrap').state, 'complete');
      assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
      if (profile.industry === 'hanuiwon') {
        assert.equal(db.get("SELECT COUNT(*) AS n FROM expense_categories WHERE name='기공료'").n, 0);
        assert.equal(db.get("SELECT COUNT(*) AS n FROM trainings WHERE name='교육 대상·주기 확인' AND needs_check=1").n, 1);
        assert.equal(db.get("SELECT COUNT(*) AS n FROM trainings WHERE needs_check<>1").n, 0);
        assert.equal(db.get("SELECT COUNT(*) AS n FROM trainings WHERE cycle_months IS NOT NULL").n, 0);
        if (demo) assert.ok(db.get('SELECT COUNT(*) AS n FROM training_records').n > 0);
        else assert.equal(db.get('SELECT COUNT(*) AS n FROM trainings').n, 1);
        if (!demo) assert.equal(settings.getSetting('clinic').hours, '');
      }
      if (!demo) for (const table of ['inv_items', 'inv_moves', 'inv_receipts', 'purchase_rows', 'purchase_orders',
        'documents', 'posts', 'schedule_entries', 'onboarding_runs', 'onboarding_checks', 'training_records', 'leave_requests', 'expenses']) {
        assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
      }
      const before = db.all('SELECT * FROM users ORDER BY id');
      require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
      assert.deepEqual(db.all('SELECT * FROM users ORDER BY id'), before);
    } finally { await s.close(); }
  }
});

test('P5: 관리자 없는 옛 DB와 편집된 초기 자료는 보존하며 setup 실패는 전부 되돌린다', async () => {
  for (const state of ['legacy', 'edited', 'rollback']) {
    const s = await startServer();
    try {
      const db = require('../server/core/db');
      const settings = require('../server/core/settings');
      const seed = require('../server/seed');
      const original = seed.bootstrapProfileDefaults;
      if (state === 'legacy') {
        db.run("DELETE FROM settings WHERE key='defaultsBootstrap'");
        require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
      }
      if (state === 'edited') db.run("UPDATE trainings SET description='사용자 편집' WHERE id=(SELECT MIN(id) FROM trainings)");
      const before = { catalogs: require('../server/modules/catalogs/store').captureInitialDefaults(),
        hr: require('../server/modules/hr/defaults').captureInitialDefaults(), marker: settings.getSetting('defaultsBootstrap') };
      const a = new Client(s.base);
      try {
        if (state === 'rollback') seed.bootstrapProfileDefaults = () => { throw new Error('controlled seed failure'); };
        const setup = await a.post('/api/auth/setup', { clinicName: '가상한의원', name: '가상원장',
          username: 'admin', password: 'Admin1234!', demo: false, profile: hanuiwon });
        if (state === 'rollback') {
          assert.equal(setup.status, 500);
          assert.equal(db.get('SELECT COUNT(*) AS n FROM users').n, 0);
          assert.deepEqual(settings.getSetting('defaultsBootstrap'), before.marker);
          assert.equal(settings.getSetting('profile').industry, 'dental');
          assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions').n, 0);
        } else {
          assert.equal(setup.status, 200);
          assert.equal(setup.data.defaultsPreserved, true);
          assert.equal(settings.getSetting('defaultsBootstrap').state, 'preserved');
          assert.equal(db.get('SELECT COUNT(*) AS n FROM documents').n, 0);
        }
        assert.deepEqual(require('../server/modules/catalogs/store').captureInitialDefaults(), before.catalogs);
        assert.deepEqual(require('../server/modules/hr/defaults').captureInitialDefaults(), before.hr);
      } finally { seed.bootstrapProfileDefaults = original; }
    } finally { await s.close(); }
  }
});

test('P5: FK 해제 migration은 자료와 적용 ID를 원자적으로 보존하고 FK를 복구한다', () => {
  const db = require('../server/core/db');
  db.open(':memory:');
  try {
    db.exec('BEGIN');
    assert.throws(() => db.migrate([{ id: 'raw_nested', foreignKeysOff: true, up: 'CREATE TABLE forbidden(id);' }]), /트랜잭션/);
    assert.equal(db.get("SELECT name FROM sqlite_master WHERE name='_migrations'"), undefined);
    db.exec('ROLLBACK');
    db.exec('CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id)); INSERT INTO parent VALUES(1); INSERT INTO child VALUES(7,1);');
    db.migrate([{ id: 'fk_rebuild', foreignKeysOff: true, up: 'CREATE TABLE replacement(id INTEGER PRIMARY KEY); INSERT INTO replacement SELECT * FROM parent; DROP TABLE parent; ALTER TABLE replacement RENAME TO parent;' }]);
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
    assert.equal(db.get('SELECT parent_id FROM child WHERE id=7').parent_id, 1);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    const broken = { id: 'fk_broken', foreignKeysOff: true, up: 'DELETE FROM parent;' };
    assert.throws(() => db.migrate([broken]), /foreign.key|외래 키/i);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM parent').n, 1);
    assert.equal(db.get('SELECT id FROM _migrations WHERE id=?', broken.id), undefined);
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
    assert.throws(() => db.tx(() => db.migrate([{ id: 'nested', foreignKeysOff: true, up: 'CREATE TABLE forbidden(id);' }])), /트랜잭션/);
    assert.equal(db.get("SELECT name FROM sqlite_master WHERE name='forbidden'"), undefined);
    db.migrate([{ id: 'fk_rebuild', foreignKeysOff: true, up: 'INVALID SQL' }]);
    assert.equal(db.all('SELECT id FROM _migrations').length, 1);
  } finally { db.close(); }
});

test('task2: 기본 치과와 한의원 설정, 편집값·기록·선택은 재시작에도 보존', async () => {
  const s = await startServer();
  try {
    const a = new Client(s.base);
    assert.equal((await a.get('/api/auth/status')).data.profile.industry, 'dental');
    const setup = await a.post('/api/auth/setup', {
      clinicName: '가상한의원', name: '가상원장', username: 'admin', password: 'Admin1234!', demo: false, profile: hanuiwon,
    });
    assert.equal(setup.status, 200);
    const before = (await a.get('/api/admin/clinic')).data;
    assert.equal(before.insuranceNote, require('../server/core/profile').clinicDefaults().insuranceNote);
    const edited = { ...before, hours: '병원 편집 시간', insuranceNote: '병원 편집 안내' };
    assert.equal((await a.put('/api/admin/clinic', edited)).status, 200);
    const db = require('../server/core/db');
    const count = db.get('SELECT COUNT(*) AS n FROM compliance_tasks').n;
    assert.ok(count > 0);
    db.run("UPDATE compliance_tasks SET name = '병원 편집 일정' WHERE id = (SELECT MIN(id) FROM compliance_tasks)");
    for (const configuration of ['a', 'b', 'c']) {
      const r = await a.put('/api/admin/profile', { ...dental, configuration });
      assert.equal(r.status, 200);
      assert.equal(r.data.connections.manuals.active, false);
      assert.equal(r.data.connections.clinical.active, false);
    }
    await a.put('/api/admin/profile', { ...hanuiwon, configuration: 'b' });
    db.close();
    const restarted = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
      const { init } = require('./server/app');
      init();
      const { getSetting } = require('./server/core/settings');
      const db = require('./server/core/db');
      console.log(JSON.stringify({
        profile: getSetting('profile'), clinic: getSetting('clinic'),
        count: db.get('SELECT COUNT(*) AS n FROM compliance_tasks').n,
        editedTask: !!db.get("SELECT id FROM compliance_tasks WHERE name = '병원 편집 일정'")
      }));
      db.close();
    `], { env: { ...process.env, DENTALAX_INDUSTRY: 'dental' }, encoding: 'utf8', timeout: 10000 });
    assert.equal(restarted.status, 0, restarted.stderr);
    const persisted = JSON.parse(restarted.stdout);
    assert.equal(persisted.profile.industry, 'hanuiwon');
    assert.equal(persisted.profile.configuration, 'b');
    assert.deepEqual(persisted.clinic, edited);
    assert.equal(persisted.count, count);
    assert.equal(persisted.editedTask, true);
    require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
    assert.deepEqual((await a.get('/api/admin/clinic')).data, edited);
    assert.equal((await a.get('/api/admin/profile')).data.industry, 'hanuiwon');
    assert.equal((await a.get('/api/admin/profile')).data.configuration, 'b');
    assert.equal(db.get('SELECT COUNT(*) AS n FROM compliance_tasks').n, count);
    assert.ok(db.get("SELECT id FROM compliance_tasks WHERE name = '병원 편집 일정'"));
    console.log('HTTP_CONTRACT', JSON.stringify({ profile: (await a.get('/api/auth/status')).data.profile, clinic: edited }));
  } finally { await s.close(); }
});

test('task2: 잘못된 업종·구성·버전·기능은 400이고 설정·계정은 변하지 않는다', async () => {
  const s = await startServer();
  try {
    const a = new Client(s.base);
    for (const profile of [
      null, [], { ...dental, industry: 'unknown' }, { ...dental, industry: '__proto__' },
      { ...dental, configuration: 'd' }, { ...dental, configVersion: 2 },
      { ...dental, features: { admin: false } }, { ...dental, features: { hr: 'false' } },
      { ...dental, role: 'staff' }, { ...dental, industry: ['dental'] }, { ...dental, features: null },
    ]) {
      const r = await a.post('/api/auth/setup', { clinicName: '가상', name: '가상원장', username: 'admin', password: 'Admin1234!', demo: false, profile });
      assert.equal(r.status, 400);
      assert.equal((await a.get('/api/auth/status')).data.setupRequired, true);
    }
    await a.setupAdmin();
    const before = (await a.get('/api/admin/profile')).data;
    assert.equal((await a.put('/api/admin/profile', { ...dental, industry: 'bad' })).status, 400);
    assert.deepEqual((await a.get('/api/admin/profile')).data, before);
    assert.equal((await new Client(s.base).put('/api/admin/profile', hanuiwon)).status, 401);
    const staff = (await makeUser(a, { name: '가상직원', role: 'staff', username: 'profile-staff' })).client;
    assert.equal((await staff.put('/api/admin/profile', hanuiwon)).status, 403);
    assert.deepEqual((await staff.get('/api/admin/profile')).data, before);
  } finally { await s.close(); }
});

test('task3: 한의원은 멸균 직접 API 전체를 막고 장비·일정·초기 자료는 유지한다', async () => {
  process.env.DENTALAX_INDUSTRY = 'hanuiwon';
  const s = await startServer({ demo: true });
  try {
    const a = s.admin;
    const db = require('../server/core/db');
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sterilization_logs').n, 0);
    assert.ok(db.get('SELECT COUNT(*) AS n FROM equipment').n > 0);
    assert.ok(db.get('SELECT COUNT(*) AS n FROM compliance_tasks').n > 0);
    const p = (await a.get('/api/admin/profile')).data;
    assert.equal(p.features['facility.sterilization'], false);
    const forbidden = [
      ['GET', '/meta'], ['GET', '/logs'], ['POST', '/logs'], ['PATCH', '/logs/1'],
      ['DELETE', '/logs/1'], ['POST', '/logs/1/bi'], ['POST', '/logs/1/resolve'],
      ['GET', '/logs?month=2026-10'], ['GET', '/../sterilization/meta'],
    ];
    for (const [method, url] of forbidden) {
      const r = await a.req(method, '/api/facility/sterilization' + url, method === 'GET' ? undefined : {});
      assert.equal(r.status, 404, method + url);
      assert.equal(r.data.error.feature, 'facility.sterilization');
    }
    assert.equal((await a.get('/api/facility/%73terilization/meta')).status, 404);
    assert.equal((await a.get('/api/facility/STERILIZATION/meta')).status, 404);
    assert.equal((await a.get('/api/facility/equipment')).status, 200);
    assert.equal((await a.get('/api/facility/compliance/tasks')).status, 200);
    const dash = (await a.get('/api/dashboard')).data;
    assert.deepEqual(dash.errors, []);
    assert.ok(![...dash.todos, ...dash.alerts, ...dash.upcoming].some((x) => x.href?.includes('sterilization')));
    console.log('HTTP_FEATURES', JSON.stringify({ industry: p.industry, features: p.features, forbidden: 404, equipment: 200, compliance: 200, sterilizationRows: 0, dashboardErrors: dash.errors }));
  } finally {
    delete process.env.DENTALAX_INDUSTRY;
    await s.close();
  }
});

test('task3: 토글은 저장된 기록·표를 보존하고 API·AI 목록/실행·요약에 즉시 같은 판정을 적용한다', async () => {
  const s = await startServer({ demo: true });
  try {
    const a = s.admin;
    const db = require('../server/core/db');
    const ai = require('../server/ai/service');
    const modules = require('../server/modules');
    const allFeatures = modules.flatMap((m) => (m.aiFeatures || []).map((f) => ({ ...f, capability: f.capability || m.name })));
    let builds = 0;
    const fakeSter = { key: 'facility.testSterilization', capability: 'facility.sterilization', build() { builds++; return { prompt: '가상' }; }, demo() { return '가상'; } };
    ai.registerFeatures([...allFeatures, fakeSter]);
    db.run("UPDATE sterilization_logs SET ci_result = 'fail', resolved_at = NULL WHERE id = (SELECT MIN(id) FROM sterilization_logs)");
    const rows = db.all('SELECT * FROM sterilization_logs ORDER BY id');
    assert.ok(rows.length > 0);
    assert.equal((await a.get('/api/facility/sterilization/meta')).status, 200);
    assert.ok((await a.get(`/api/facility/equipment/${rows[0].sterilizer_id}`)).data.sterilizationCount > 0);
    assert.ok((await a.get('/api/dashboard')).data.alerts.some((x) => x.id === `ster-fail-${rows[0].id}`));
    assert.ok(ai.getFeature(fakeSter.key));
    assert.ok(ai.getFeature('docs.write'), '문서 AI의 기존 docs ID는 documents 모듈에 연결');
    await a.put('/api/admin/profile', { ...hanuiwon, features: { board: false } });
    assert.equal((await a.get('/api/board/posts')).status, 404);
    assert.equal((await a.get('/api/facility/sterilization/meta')).status, 404);
    const listed = (await a.get('/api/admin/ai')).data.features;
    assert.ok(!listed.some((f) => f.key.startsWith('board.') || f.key === fakeSter.key));
    for (const feature of ['board.polish', fakeSter.key]) {
      assert.equal((await a.post('/api/ai/run', { feature, input: { kind: 'notice', text: '가상 공지' } })).status, 404);
    }
    assert.equal(builds, 0, '차단된 AI는 지시 작성·데모·공급자 호출 전 거부');
    assert.deepEqual(db.all('SELECT * FROM sterilization_logs ORDER BY id'), rows);
    const dash = (await a.get('/api/dashboard')).data;
    assert.deepEqual(dash.errors, []);
    assert.equal(dash.notices.length, 0);
    assert.ok(![...dash.todos, ...dash.alerts, ...dash.upcoming].some((x) => x.href?.includes('sterilization')));
    assert.equal((await a.get('/api/facility/equipment')).status, 200);
    assert.equal(Object.hasOwn((await a.get(`/api/facility/equipment/${rows[0].sterilizer_id}`)).data, 'sterilizationCount'), false);
    assert.equal((await a.get('/api/facility/compliance/tasks')).status, 200);
    await a.put('/api/admin/profile', dental);
    assert.equal((await a.get('/api/facility/sterilization/meta')).status, 200);
    assert.ok((await a.get('/api/dashboard')).data.alerts.some((x) => x.id === `ster-fail-${rows[0].id}`));
    assert.ok(ai.getFeature(fakeSter.key));
    assert.ok(ai.listFeatures().some((f) => f.key === 'board.polish'));
    assert.deepEqual(db.all('SELECT * FROM sterilization_logs ORDER BY id'), rows);
    ai.registerFeatures(allFeatures);
    assert.equal(ai.getFeature(fakeSter.key), undefined, '재등록은 옛 기능을 제거');
    assert.equal((await a.post('/api/ai/run', { feature: fakeSter.key })).status, 404);
    await a.put('/api/admin/profile', { ...dental, features: { documents: false } });
    assert.equal(ai.getFeature('docs.write'), undefined);
    assert.equal((await a.post('/api/ai/run', { feature: 'docs.write', input: {} })).status, 404);
    console.log('HTTP_TOGGLE', JSON.stringify({ preservedSterilizationRows: rows.length, disabledAPI: 404, disabledAI: 404, builds, reenabledAPI: 200, staleAI: 404 }));
  } finally { await s.close(); }
});

test('task3: 모듈 전체 비활성은 starter·demo와 하위 API·기능·요약에도 적용한다', async () => {
  const s = await startServer();
  try {
    const a = new Client(s.base);
    const profile = { ...dental, features: { facility: false, board: false } };
    const r = await a.post('/api/auth/setup', { clinicName: '가상', name: '가상원장', username: 'admin', password: 'Admin1234!', demo: true, profile });
    assert.equal(r.status, 200);
    const db = require('../server/core/db');
    for (const table of ['equipment', 'sterilization_logs', 'compliance_tasks', 'posts']) {
      assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    }
    const view = (await a.get('/api/admin/profile')).data;
    assert.equal(view.features['facility.equipment'], false);
    assert.equal((await a.get('/api/facility/equipment')).status, 404);
    assert.equal((await a.get('/api/facility/compliance/tasks')).status, 404);
    require('../server/seed').seedStarter();
    assert.equal(db.get('SELECT COUNT(*) AS n FROM compliance_tasks').n, 0);
    await a.put('/api/admin/profile', dental);
    assert.equal((await a.get('/api/facility/equipment')).status, 200);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM equipment').n, 0, '활성화만으로 자료 재생성 없음');
  } finally { await s.close(); }
});

test('task2: 기존 DB는 치과로 이전하며 기존 편집값과 업무 이력을 초기화하지 않는다', async () => {
  const s = await startServer({ demo: true });
  try {
    const db = require('../server/core/db');
    const before = db.get('SELECT COUNT(*) AS n FROM sterilization_logs').n;
    db.run("DELETE FROM settings WHERE key = 'profile'");
    require('../server/core/settings').patchSetting('clinic', { name: '기존 병원', hours: '기존 편집 시간' });
    db.close();
    process.env.DENTALAX_INDUSTRY = 'hanuiwon';
    require('../server/core/config').reloadConfig();
    require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
    assert.equal((await s.admin.get('/api/admin/profile')).data.industry, 'dental');
    assert.equal((await s.admin.get('/api/admin/clinic')).data.hours, '기존 편집 시간');
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sterilization_logs').n, before);
  } finally {
    delete process.env.DENTALAX_INDUSTRY;
    await s.close();
  }
});

test('task2: 잘못된 시작 설정은 명확히 실패하고 새 설치는 지정된 업종을 저장한다', async () => {
  for (const [key, value] of [['DENTALAX_INDUSTRY', 'bad'], ['DENTALAX_CONFIGURATION', 'z'], ['DENTALAX_CONFIG_VERSION', '2']]) {
    const r = spawnSync(process.execPath, ['-e', "require('./server/core/config')"], { env: { ...process.env, [key]: value }, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /\[설정\]/);
  }
  process.env.DENTALAX_INDUSTRY = 'hanuiwon';
  const s = await startServer();
  try {
    assert.equal((await new Client(s.base).get('/api/auth/status')).data.profile.industry, 'hanuiwon');
  } finally {
    delete process.env.DENTALAX_INDUSTRY;
    await s.close();
  }
});

test('task2: 손상되거나 미래 버전인 저장 설정은 조용히 기본값으로 실행하지 않는다', async () => {
  const s = await startServer();
  try {
    const db = require('../server/core/db');
    for (const value of ['{broken', JSON.stringify({ ...dental, configVersion: 999 })]) {
      db.run("UPDATE settings SET value = ? WHERE key = 'profile'", value);
      db.close();
      assert.throws(() => require('../server/app').init(path.join(s.dataDir, 'dentalax.db')), /\[설정\] 저장된 업종 설정/);
      db.run("UPDATE settings SET value = ? WHERE key = 'profile'", JSON.stringify(dental));
    }
  } finally { await s.close(); }
});
