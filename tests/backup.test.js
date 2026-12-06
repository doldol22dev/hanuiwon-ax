/*
 * 이 파일이 하는 일: 백업·복원·초기화 자동 테스트
 *  - 수동 백업 → 데이터 변경 → 복원하면 원래대로 돌아오는지
 *  - 복원 전 자동 백업, 잘못된 파일/이름 거부, 보관 개수 정리, 하루 한 번 자동 백업 판단
 *  - 초기화(업무 데이터 삭제, 계정·설정 유지)와 데모 데이터 다시 넣기
 */
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Client } = require('./helpers');

let s;
before(async () => {
  const root = path.resolve(__dirname, '../.omo/evidence/hanuiwon-a-20261019/run/p6-r');
  fs.mkdirSync(root, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(root, 'test-data-'));
  process.env.DENTALAX_DATA_DIR = dataDir;
  process.env.DENTALAX_OPEN_BROWSER = 'false';
  require('../server/core/config').reloadConfig();
  require('../server/core/secrets').resetMasterKeyCache();
  const { init, createApp } = require('../server/app');
  init(path.join(dataDir, 'dentalax.db'));
  const server = await new Promise((resolve) => {
    const server = createApp().listen(5420, '127.0.0.1', () => resolve(server));
  });
  s = {
    dataDir, base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      require('../server/core/db').close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
  s.admin = new Client(s.base);
  await s.admin.setupAdmin({ demo: true });
});
after(async () => s && s.close());
const candidates = new Set();
afterEach(() => {
  for (const file of candidates) fs.rmSync(file, { force: true });
  candidates.clear();
});

function candidate(edit) {
  const backup = require('../server/core/backup');
  const name = backup.createBackup().name;
  const file = path.join(backup.backupDir(), name);
  candidates.add(file);
  const conn = new DatabaseSync(file);
  try { edit(conn); } finally { conn.close(); }
  return { name, file };
}

test('P6: 미래 migration 후보는 승인 옵션으로도 교체 전에 거부한다', () => {
  const backup = require('../server/core/backup');
  const db = require('../server/core/db');
  const { file } = candidate((c) => c.exec("INSERT INTO _migrations VALUES ('future_999', '2099-01-01')"));
  const bytes = fs.readFileSync(db.currentFile());
  const listing = backup.listBackups();
  assert.throws(() => backup.restoreBackup(path.basename(file), {
    migrateOlder: true, legacyConfirmation: require('../server/core/config').config.instanceId,
  }), (e) => e.status === 409 && e.extra?.kind === 'unsupported_schema');
  assert.deepEqual(fs.readFileSync(db.currentFile()), bytes);
  assert.deepEqual(backup.listBackups(), listing);
});

test('P6: 옛 schema는 명시 승인 없이는 원본과 후보에 쓰지 않는다', () => {
  const backup = require('../server/core/backup');
  const db = require('../server/core/db');
  const { file } = candidate((c) => c.exec("DELETE FROM _migrations WHERE id = 'board_002'; ALTER TABLE posts DROP COLUMN include_in_kb; ALTER TABLE posts DROP COLUMN visibility;"));
  const bytes = fs.readFileSync(db.currentFile());
  const source = fs.readFileSync(file);
  assert.throws(() => backup.validateDbFile(file), (e) =>
    e.status === 409 && e.extra?.migrationConfirmationRequired === true && e.extra.missingMigrations.includes('board_002'));
  assert.deepEqual(fs.readFileSync(db.currentFile()), bytes);
  assert.deepEqual(fs.readFileSync(file), source);
});

test('P6: 실제 migration SQL 실패 뒤 원본 자료와 로그인이 살아 있다', async () => {
  const backup = require('../server/core/backup');
  // 기록만 지우고 표는 남겨 실제 CREATE TABLE migration 충돌을 일으킵니다.
  const { name } = candidate((c) => c.exec("DELETE FROM _migrations WHERE id = 'board_002'"));
  const created = await s.admin.post('/api/board/posts', { kind: 'notice', title: '원본 복귀 증거' });
  assert.equal(created.status, 201);
  const result = await s.admin.post(`/api/admin/backups/${name}/restore`, { migrateOlder: true });
  assert.equal(result.status, 500);
  assert.equal(result.data.error.restoreRolledBack, true);
  assert.equal((await s.admin.get(`/api/board/posts/${created.data.id}`)).status, 200);
  const fresh = new Client(s.base);
  assert.equal((await fresh.login('admin', 'Admin1234!')).status, 200);
  assert.equal((await fresh.get(`/api/board/posts/${created.data.id}`)).data.title, '원본 복귀 증거');
});

test('P6: 열기 전 standalone 사전 검사는 등록 절차 없이 실제 목록을 사용한다', async () => {
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const { file } = candidate(() => {});
  const result = await promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    const assert = require('node:assert/strict');
    const backup = require('./server/core/backup');
    assert.equal(backup.validateDbFile(process.argv[1]), undefined);
    assert.throws(() => require('./server/core/db').db(), /DB가 열려 있지/);
    assert.ok(require('./server/app').migrationGroups.flat().length > 1);
    console.log('PREFLIGHT_WITHOUT_OPEN_PASS');
  `, file], { env: process.env });
  assert.match(result.stdout, /PREFLIGHT_WITHOUT_OPEN_PASS/);
});

test('P6: 모듈의 중간 migration 누락과 손상·타병원은 승인으로 우회하지 못한다', async () => {
  const backup = require('../server/core/backup');
  const instanceId = require('../server/core/config').config.instanceId;
  const edits = [
    { edit: (c) => c.exec("DELETE FROM _migrations WHERE id = 'board_001'"), status: 409 },
    { edit: (c) => c.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ instanceId: require('node:crypto').randomUUID() }), 'instanceIdentity'), status: 409 },
    { edit: (c) => c.prepare('UPDATE settings SET value = ? WHERE key = ?').run('null', 'instanceIdentity'), status: 400 },
  ];
  for (const { edit, status } of edits) {
    const { name, file } = candidate(edit);
    const source = fs.readFileSync(file);
    const before = (await s.admin.get('/api/board/posts')).data;
    const listing = backup.listBackups();
    for (const request of [
      () => s.admin.post(`/api/admin/backups/${name}/restore`, { legacyConfirmation: instanceId, migrateOlder: true }),
      () => s.admin.req('POST', `/api/admin/backups/upload?legacyConfirmation=${instanceId}&migrateOlder=true`, source),
    ]) {
      assert.equal((await request()).status, status);
      assert.deepEqual((await s.admin.get('/api/board/posts')).data, before);
      assert.deepEqual(backup.listBackups(), listing);
      assert.deepEqual(fs.readFileSync(file), source);
    }
  }
  assert.equal((await s.admin.post('/api/admin/backups/upload', { data: 'not a file' })).status, 400);
  assert.equal((await s.admin.req('POST', '/api/admin/backups/upload', Buffer.from('SQLite format 3' + '\0'.repeat(256)))).status, 400);
});

test('P6: 실제 재개방 뒤 실패해도 원본 세션·자료·첨부·검색이 복귀한다', async (t) => {
  const backup = require('../server/core/backup');
  const db = require('../server/core/db');
  const { file } = candidate(() => {});
  const created = await s.admin.post('/api/board/posts', { kind: 'notice', title: '재개방원본', body: '재개방보존표식', includeInKb: true });
  const attachment = await s.admin.post('/api/documents/files', { name: 'restore.txt', mime: 'text/plain', data: Buffer.from('가상 원본 첨부').toString('base64'), category: '서식' });
  assert.equal(attachment.status, 201);
  const open = db.open;
  let first = true;
  const mocked = t.mock.method(db, 'open', (target) => {
    const conn = open(target);
    if (first) {
      first = false;
      assert.equal(db.get('SELECT id FROM posts WHERE id = ?', created.data.id), undefined);
      throw new Error('P6 forced failure after actual DatabaseSync open');
    }
    return conn;
  });
  try {
    assert.throws(() => backup.restoreFromFile(file), (e) => e.extra?.restoreRolledBack === true);
  } finally { mocked.mock.restore(); }
  assert.equal((await s.admin.get(`/api/board/posts/${created.data.id}`)).status, 200);
  assert.equal((await s.admin.get(`/api/documents/files/${attachment.data.id}/download`)).data, '가상 원본 첨부');
  const sources = require('../server/modules/assistant/sources');
  const user = db.get("SELECT * FROM users WHERE username = 'admin'");
  assert.ok(sources.findSources('재개방보존표식', user).some((x) => x.title === '재개방원본'));
});

test('P6: 후보 복사와 원자적 교체 실패는 원본 연결과 자료를 보존한다', async (t) => {
  const backup = require('../server/core/backup');
  const db = require('../server/core/db');
  const { file } = candidate(() => {});
  const before = (await s.admin.get('/api/board/posts')).data;
  const source = fs.readFileSync(file);
  for (const method of ['copyFileSync', 'renameSync']) {
    const original = fs[method];
    let first = true;
    const mocked = t.mock.method(fs, method, (...args) => {
      if (first) { first = false; throw new Error(`P6 forced ${method} failure`); }
      return original(...args);
    });
    try { assert.throws(() => backup.restoreFromFile(file)); } finally { mocked.mock.restore(); }
    assert.equal(fs.existsSync(db.currentFile() + '.restoring'), false);
    assert.deepEqual((await s.admin.get('/api/board/posts')).data, before);
    assert.deepEqual(fs.readFileSync(file), source);
  }
});

test('P6: 옛 구조와 출처 확인은 독립이며 literal true 승인만 이전한다', async () => {
  const instanceId = require('../server/core/config').config.instanceId;
  const { name, file } = candidate((c) => c.exec("DELETE FROM settings WHERE key = 'instanceIdentity'; DELETE FROM _migrations WHERE id = 'board_002'; ALTER TABLE posts DROP COLUMN include_in_kb; ALTER TABLE posts DROP COLUMN visibility;"));
  assert.equal((await s.admin.post(`/api/admin/backups/${name}/restore`, { migrateOlder: true })).data.error.legacyConfirmationRequired, true);
  for (const migrateOlder of [undefined, false, 'true', 1]) {
    const result = await s.admin.post(`/api/admin/backups/${name}/restore`, { legacyConfirmation: instanceId, migrateOlder });
    assert.equal(result.status, 409);
    assert.equal(result.data.error.migrationConfirmationRequired, true);
  }
  const bytes = fs.readFileSync(file);
  const result = await s.admin.req('POST', `/api/admin/backups/upload?legacyConfirmation=${instanceId}&migrateOlder=true`, bytes);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal((await s.admin.get('/api/board/posts')).status, 401);
  assert.equal((await s.admin.login('admin', 'Admin1234!')).status, 200);
  assert.equal((await s.admin.get('/api/admin/backups')).data.instanceId, instanceId);
  assert.ok(require('../server/core/db').get("SELECT id FROM _migrations WHERE id = 'board_002'"));
  assert.deepEqual(fs.readFileSync(file), bytes);
});

test('P6: 성공은 백업 안팎 모든 세션·검색 세대·AI 연결 시험을 폐기한다', async () => {
  const backup = require('../server/core/backup');
  const db = require('../server/core/db');
  const service = require('../server/ai/service');
  const state = require('../server/ai/state');
  const sources = require('../server/modules/assistant/sources');
  const old = new Client(s.base);
  assert.equal((await old.login('admin', 'Admin1234!')).status, 200);
  assert.equal((await s.admin.put('/api/admin/ai/key', { provider: 'openai', key: 'p6-fake-only' })).status, 200);
  const settings = service.getAiSettings();
  const token = state.beginTest('openai', settings);
  assert.equal(state.finishTest('openai', settings, token, { state: 'success' }), true);
  const user = db.get("SELECT * FROM users WHERE username = 'admin'");
  const previous = sources.readSearchCorpus(user);
  const index = sources.getIndex(user, previous);
  const { file } = candidate(() => {});
  const bytes = fs.readFileSync(file);
  const late = new Client(s.base);
  assert.equal((await late.login('admin', 'Admin1234!')).status, 200);
  const pendingTest = state.beginTest('openai', settings);
  const version = state.version('openai', settings);
  backup.restoreFromFile(file);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions').n, 0);
  for (const client of [s.admin, old, late]) assert.equal((await client.get('/api/board/posts')).status, 401);
  assert.notEqual(sources.readSearchCorpus(user).dbGeneration, previous.dbGeneration);
  assert.notEqual(sources.getIndex(user), index);
  assert.notEqual(state.version('openai', settings), version);
  assert.equal(state.connectionView('openai', settings).state, 'unchecked');
  assert.equal(state.finishTest('openai', settings, pendingTest, { state: 'success' }), false);
  assert.equal(state.keyView('openai').state, 'saved');
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal((await s.admin.login('admin', 'Admin1234!')).status, 200);
});

test('P6: 복원 중 늦게 끝난 실제 AI 관문 요청은 세션 재사용 없이 거부한다', { timeout: 10000 }, async () => {
  const db = require('../server/core/db');
  const service = require('../server/ai/service');
  const backup = require('../server/core/backup');
  const feature = service.getFeature('assistant.ask');
  const { file } = candidate(() => {});
  const demo = feature.demo;
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('demo entry timeout')), 5000); });
  feature.demo = async (...args) => { entered.resolve(); await released.promise; return demo(...args); };
  const req = { headers: { cookie: s.admin.cookie }, user: db.get("SELECT * FROM users WHERE username = 'admin'") };
  const pending = service.runFeature('assistant.ask', { question: '재개방보존표식' }, req);
  const rejected = assert.rejects(pending, (e) => e.status === 401 && e.extra?.kind === 'stale');
  try {
    await Promise.race([entered.promise, deadline]);
    backup.restoreFromFile(file);
  } finally {
    clearTimeout(timer);
    released.resolve();
    feature.demo = demo;
    await rejected;
  }
  assert.equal((await s.admin.login('admin', 'Admin1234!')).status, 200);
});

test('P6: DB만 복원하면 로컬 열쇠는 유지하고 읽기 불가와 키 없음을 구분한다', async () => {
  const backup = require('../server/core/backup');
  const state = require('../server/ai/state');
  const keyFile = path.join(s.dataDir, 'secret.key');
  const stat = fs.statSync(keyFile);
  const { file } = candidate((c) => c.exec("UPDATE secrets SET ciphertext = 'AA==' WHERE name = 'ai_key_openai'"));
  backup.restoreFromFile(file);
  assert.equal(fs.statSync(keyFile).mtimeMs, stat.mtimeMs);
  assert.equal(state.keyView('openai').state, 'unreadable');
  assert.equal(state.keyView('gemini').state, 'missing');
  assert.equal((await s.admin.login('admin', 'Admin1234!')).status, 200);
  const ai = (await s.admin.get('/api/admin/ai')).data;
  assert.equal(ai.keys.openai.saved, true);
  assert.equal(ai.keys.openai.readable, false);
});

test('백업 → 변경 → 복원하면 백업 시점으로 돌아간다', async () => {
  const before1 = (await s.admin.get('/api/board/posts')).data.total;
  const b = await s.admin.post('/api/admin/backups');
  assert.equal(b.status, 201);
  assert.match(b.data.name, /^dentalax_\d{8}_\d{6}_manual\.db$/);
  assert.ok(fs.existsSync(path.join(s.dataDir, 'backups', b.data.name)));

  await s.admin.post('/api/board/posts', { kind: 'notice', title: '백업 후에 쓴 글' });
  assert.equal((await s.admin.get('/api/board/posts')).data.total, before1 + 1);

  const r = await s.admin.post(`/api/admin/backups/${b.data.name}/restore`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.preRestoreBackup, /prerestore/);
  // 복원 성공은 백업에 포함된 세션도 모두 폐기하므로 다시 로그인
  const c = new Client(s.base);
  await c.login('admin', 'Admin1234!');
  assert.equal((await c.get('/api/board/posts')).data.total, before1);
  const list = (await c.get('/api/admin/backups')).data.backups;
  assert.ok(list.some((x) => x.reason === 'prerestore'), '복원 전 상태도 백업으로 남음');
  s.admin = c;
});

test('백업 파일을 내려받을 수 있다', async () => {
  const list = (await s.admin.get('/api/admin/backups')).data.backups;
  const r = await s.admin.get(`/api/admin/backups/${list[0].name}/download`);
  assert.equal(r.status, 200);
  assert.equal(r.data.subarray(0, 15).toString('latin1'), 'SQLite format 3');
  assert.deepEqual(r.data, fs.readFileSync(path.join(s.dataDir, 'backups', list[0].name)));
  assert.match(r.headers.get('content-disposition'), /attachment/);
  assert.equal((await s.admin.get('/api/admin/backups/..%2fdentalax.db/download')).status, 400);
  assert.equal((await s.admin.get('/api/admin/backups/dentalax_20000101_000000_manual.db/download')).status, 404);
});

test('경로 조작 이름이나 엉뚱한 파일로는 복원할 수 없다', async () => {
  assert.equal((await s.admin.post('/api/admin/backups/..%2f..%2fdentalax.db/restore')).status, 400);
  assert.equal((await s.admin.post('/api/admin/backups/dentalax_20260101_000000_manual.db/restore')).status, 404);
  const bad = await s.admin.req('POST', '/api/admin/backups/upload', Buffer.from('this is not a database at all, just text'.repeat(5)));
  assert.equal(bad.status, 400);
  assert.match(bad.data.error.message, /백업 파일/);
});

test('같은 병원 식별자를 보존한 백업 파일(업로드)로 복원할 수 있다', async () => {
  const saved = await s.admin.post('/api/admin/backups');
  assert.equal(saved.status, 201);
  const file = fs.readFileSync(path.join(s.dataDir, 'backups', saved.data.name));
  const r = await s.admin.req('POST', '/api/admin/backups/upload', file);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = new Client(s.base);
  assert.equal((await c.login('admin', 'Admin1234!')).status, 200);
  s.admin = c;
});

test('보관 개수를 넘으면 오래된 백업부터 지운다', async () => {
  await s.admin.put('/api/admin/backups/settings', { keep: 3, hour: 12, minute: 30 });
  const backup = require('../server/core/backup');
  const dir = backup.backupDir();
  // 날짜가 다른 오래된 백업 파일 5개를 흉내 냄
  for (let i = 1; i <= 5; i++) fs.copyFileSync(path.join(s.dataDir, 'dentalax.db'), path.join(dir, `dentalax_2025010${i}_120000_auto.db`));
  backup.createBackup('manual');
  const normal = backup.listBackups().filter((b) => b.reason !== 'prerestore');
  assert.equal(normal.length, 3);
  assert.ok(!normal.some((b) => b.name.startsWith('dentalax_2025010')), '가장 오래된 것부터 삭제');
});

test('자동 백업은 정해진 시각 이후 하루 한 번만 만든다', () => {
  const backup = require('../server/core/backup');
  const early = new Date();
  early.setHours(8, 0, 0, 0);
  assert.equal(backup.autoBackupTick(early), null, '12:30 전에는 만들지 않음');
  const late = new Date();
  late.setHours(15, 0, 0, 0);
  const first = backup.autoBackupTick(late);
  assert.ok(first && first.reason === 'auto');
  assert.equal(backup.autoBackupTick(late), null, '오늘 이미 만들었으면 다시 만들지 않음');
});

test('초기화하면 업무 데이터와 데모 직원이 지워지고 계정·설정은 남는다', async () => {
  assert.equal((await s.admin.post('/api/admin/reset', { confirm: '아니오' })).status, 400);
  const r = await s.admin.post('/api/admin/reset', { confirm: '초기화' });
  assert.equal(r.status, 200);
  assert.match(r.data.backup, /manual/);
  assert.equal((await s.admin.get('/api/board/posts')).data.total, 0);
  const users = (await s.admin.get('/api/admin/users')).data.users;
  assert.ok(users.every((u) => !u.isDemo));
  assert.ok(users.some((u) => u.username === 'admin'));
  const sys = (await s.admin.get('/api/admin/system')).data;
  assert.equal(sys.hasDemoData, false);
  // 초기화 뒤에도 실사용 기본 서식(법정 일정 항목·체크리스트 템플릿 등)은 다시 들어감
  const { get } = require('../server/core/db');
  assert.ok(get('SELECT COUNT(*) AS n FROM compliance_tasks').n >= 10);
  assert.equal(get('SELECT COUNT(*) AS n FROM compliance_tasks WHERE next_due IS NOT NULL').n, 0, '날짜는 비워 둠');
  assert.equal(get('SELECT COUNT(*) AS n FROM checklist_templates').n, 3);
  assert.equal(get('SELECT COUNT(*) AS n FROM checklist_runs').n, 0);
  assert.ok(get('SELECT COUNT(*) AS n FROM message_templates').n > 0);
  assert.equal(get('SELECT COUNT(*) AS n FROM onboarding_templates').n, 2);
  // 다시 넣기 (기본 서식과 겹치지 않게 비우고 넣음)
  assert.equal((await s.admin.post('/api/admin/seed-demo')).status, 200);
  assert.ok((await s.admin.get('/api/board/posts')).data.total >= 5);
  assert.equal(get('SELECT COUNT(*) AS n FROM checklist_templates').n, 3, '템플릿 중복 없음');
  assert.equal(get('SELECT COUNT(*) AS n FROM onboarding_templates').n, 2);
});
