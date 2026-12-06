/*
 * 이 파일이 하는 일: 별도 Node 프로세스 두 개의 병원·쿠키·키·백업 격리를 검증합니다.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startInstance, Client } = require('./helpers');

test('두 실제 프로세스의 병원 식별·세션·CSRF·키·백업은 독립적이다', { timeout: 45000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentalax-instances-'));
  const aDir = path.join(dir, 'a');
  const bDir = path.join(dir, 'b');
  let a, b;
  t.after(async () => {
    for (const s of [a, b]) if (s) assert.deepEqual(await s.stop(), { pid: s.pid, code: 0, signal: null });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  a = await startInstance(aDir);
  b = await startInstance(bDir);
  assert.notEqual(a.pid, b.pid);
  const A = new Client(a.base), B = new Client(b.base);
  await A.setupAdmin();
  await B.setupAdmin();
  const identity = async (c) => (await c.get('/api/admin/backups')).data.instanceId;
  const aId = await identity(A), bId = await identity(B);
  assert.notEqual(aId, bId);
  assert.notEqual(A.cookie.split('=')[0], B.cookie.split('=')[0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(aDir, 'instance.json'))).instanceId, aId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bDir, 'instance.json'))).instanceId, bId);

  const aPost = await A.post('/api/board/posts', { kind: 'notice', title: '가상 A 병원만의 공지' });
  const bPost = await B.post('/api/board/posts', { kind: 'notice', title: '가상 B 병원만의 공지' });
  assert.equal(aPost.status, 201);
  assert.equal(bPost.status, 201);
  const aRows = (await A.get('/api/board/posts')).data;
  const bRows = (await B.get('/api/board/posts')).data;
  assert.equal(aRows.total, 1);
  assert.equal(bRows.total, 1);
  assert.notEqual(aRows.rows[0].title, bRows.rows[0].title);

  for (const [from, to] of [[A, B], [B, A]]) {
    const cross = new Client(to.base);
    cross.cookie = from.cookie;
    cross.csrf = from.csrf;
    assert.equal((await cross.get('/api/board/posts')).status, 401);
    assert.equal((await cross.post('/api/board/posts', { kind: 'notice', title: '거부' })).status, 401);
    // 쿠키 이름만 대상 병원의 이름으로 바꿔도 토큰은 대상 DB에 없습니다.
    cross.cookie = to.cookie.split('=')[0] + '=' + from.cookie.split('=')[1];
    assert.equal((await cross.get('/api/board/posts')).status, 401);
    cross.cookie = to.cookie;
    assert.equal((await cross.post('/api/board/posts', { kind: 'notice', title: '거부' })).status, 403);
    const wrongOrigin = await to.req('POST', '/api/board/posts', { kind: 'notice', title: '거부' }, { origin: from.base });
    assert.equal(wrongOrigin.status, 403);
  }

  for (const [c, key] of [[A, 'fake-key-clinic-a'], [B, 'fake-key-clinic-b']]) {
    assert.equal((await c.put('/api/admin/ai/key', { provider: 'openai', key })).status, 200);
    assert.equal((await c.get('/api/admin/ai')).data.keys.openai.readable, true);
  }
  const aKey = fs.readFileSync(path.join(aDir, 'secret.key'));
  const bKey = fs.readFileSync(path.join(bDir, 'secret.key'));
  assert.notDeepEqual(aKey, bKey);
  // 가짜 암호화 자료만 옮겨 다른 병원 열쇠로 풀리지 않는지 확인합니다.
  const adb = new DatabaseSync(path.join(aDir, 'dentalax.db'), { readOnly: true });
  const secret = adb.prepare('SELECT * FROM secrets WHERE name = ?').get('ai_key_openai');
  adb.close();
  const bdb = new DatabaseSync(path.join(bDir, 'dentalax.db'));
  bdb.prepare('INSERT INTO secrets (name,ciphertext,iv,tag,hint,updated_at) VALUES (?,?,?,?,?,?)')
    .run('ai_key_gemini', secret.ciphertext, secret.iv, secret.tag, secret.hint, secret.updated_at);
  bdb.close();
  assert.equal((await B.get('/api/admin/ai')).data.keys.openai.readable, true);
  const foreignKey = (await B.get('/api/admin/ai')).data.keys.gemini;
  assert.equal(foreignKey.saved, true);
  assert.equal(foreignKey.readable, false);

  const saved = await A.post('/api/admin/backups');
  assert.equal(saved.status, 201);
  const bytes = (await A.get(`/api/admin/backups/${saved.data.name}/download`)).data;
  const bBackupDir = path.join(bDir, 'backups');
  const before = fs.existsSync(bBackupDir) ? fs.readdirSync(bBackupDir) : [];
  const foreign = await B.req('POST', '/api/admin/backups/upload', bytes);
  assert.equal(foreign.status, 409);
  // 명시 확인은 식별자 없는 백업에만 적용되며 타병원 우회 수단이 아닙니다.
  assert.equal((await B.req('POST', `/api/admin/backups/upload?legacyConfirmation=${bId}`, bytes)).status, 409);
  assert.deepEqual(fs.readdirSync(bBackupDir), before);
  assert.deepEqual((await B.get('/api/board/posts')).data, bRows);
  fs.writeFileSync(path.join(bBackupDir, saved.data.name), bytes);
  assert.equal((await B.post(`/api/admin/backups/${saved.data.name}/restore`, { legacyConfirmation: bId })).status, 409);
  assert.equal(fs.readdirSync(bBackupDir).filter((n) => n.includes('prerestore')).length, 0);
  assert.deepEqual((await B.get('/api/board/posts')).data, bRows);

  const legacyPath = path.join(dir, 'legacy.db');
  fs.writeFileSync(legacyPath, bytes);
  const legacy = new DatabaseSync(legacyPath);
  legacy.prepare('DELETE FROM settings WHERE key = ?').run('instanceIdentity');
  legacy.close();
  const legacyBytes = fs.readFileSync(legacyPath);
  const malformed = new DatabaseSync(legacyPath);
  malformed.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)').run('instanceIdentity', 'null', new Date().toISOString());
  const malformedName = 'dentalax_20000102_000000_upload.db';
  const aBackupDir = path.join(aDir, 'backups');
  const clinicBefore = (await A.get('/api/admin/clinic')).data;
  try {
    for (const owner of [null, {}, { instanceId: 123 }, { instanceId: '' }, { instanceId: 'not-a-uuid' },
      { instanceId: aId.slice(0, 14) + '1' + aId.slice(15) }, [aId]]) {
      malformed.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(owner), 'instanceIdentity');
      const candidate = fs.readFileSync(legacyPath);
      fs.writeFileSync(path.join(aBackupDir, malformedName), candidate);
      const listingBefore = fs.readdirSync(aBackupDir).sort();
      const label = JSON.stringify(owner);
      assert.equal((await A.req('POST', `/api/admin/backups/upload?legacyConfirmation=${aId}`, candidate)).status, 400, 'upload: ' + label);
      assert.equal((await A.post(`/api/admin/backups/${malformedName}/restore`, { legacyConfirmation: aId })).status, 400, 'listed: ' + label);
      assert.deepEqual(fs.readdirSync(aBackupDir).sort(), listingBefore, label);
      assert.equal(fs.readdirSync(aBackupDir).filter((n) => n.includes('prerestore')).length, 0, label);
      assert.deepEqual((await A.get('/api/admin/clinic')).data, clinicBefore, label);
      assert.deepEqual((await A.get('/api/board/posts')).data, aRows, label);
      assert.equal(await identity(A), aId, label);
    }
  } finally {
    malformed.close();
    fs.rmSync(path.join(aBackupDir, malformedName), { force: true });
  }
  const denied = await A.req('POST', '/api/admin/backups/upload', legacyBytes);
  assert.equal(denied.status, 409);
  assert.equal(denied.data.error.legacyConfirmationRequired, true);
  assert.equal((await A.req('POST', '/api/admin/backups/upload?legacyConfirmation=true', legacyBytes)).status, 409);
  assert.equal((await A.req('POST', `/api/admin/backups/upload?legacyConfirmation=${aId}`, legacyBytes)).status, 200);
  await A.login('admin', 'Admin1234!');
  assert.equal(await identity(A), aId);
  assert.deepEqual((await A.get('/api/board/posts')).data, aRows);
  const legacyName = 'dentalax_20000101_000000_manual.db';
  fs.writeFileSync(path.join(aDir, 'backups', legacyName), legacyBytes);
  assert.equal((await A.post(`/api/admin/backups/${legacyName}/restore`)).status, 409);
  assert.equal((await A.post(`/api/admin/backups/${legacyName}/restore`, { legacyConfirmation: bId })).status, 409);
  assert.equal((await A.post(`/api/admin/backups/${legacyName}/restore`, { legacyConfirmation: aId })).status, 200);
  await A.login('admin', 'Admin1234!');

  await A.put('/api/admin/clinic', { name: '수정한 가상 이름' });
  assert.equal(await identity(A), aId);
  const oldCookie = A.cookie;
  assert.deepEqual(await a.stop(), { pid: a.pid, code: 0, signal: null });
  a = await startInstance(aDir);
  A.base = a.base;
  assert.equal(await identity(A), aId);
  assert.equal(A.cookie, oldCookie);
  assert.equal((await A.get('/api/admin/clinic')).data.name, '수정한 가상 이름');
  assert.equal((await A.get('/api/admin/ai')).data.keys.openai.readable, true);
  assert.deepEqual(fs.readFileSync(path.join(aDir, 'secret.key')), aKey);
  const logout = await A.post('/api/auth/logout');
  assert.ok(logout.headers.get('set-cookie').startsWith(oldCookie.split('=')[0] + '=;'));
  const stale = new Client(a.base);
  stale.cookie = oldCookie;
  assert.equal((await stale.get('/api/board/posts')).status, 401);
  assert.equal((await B.get('/api/board/posts')).status, 200);
  assert.equal((await B.get('/api/board/posts')).data.rows[0].title, bRows.rows[0].title);
  assert.deepEqual(await a.stop(), { pid: a.pid, code: 0, signal: null });
  a = null;
  assert.equal((await B.get('/api/board/posts')).status, 200);
  console.log('REAL_PROCESS_ISOLATION_PASS: identity/cookies/csrf/records/keys/foreign+legacy backup/restart/logout/shutdown');
});

test('식별자 도입 전의 기존 설치는 자료와 가짜 키를 지우지 않고 이전한다', { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentalax-instance-existing-'));
  let server;
  t.after(async () => {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server = await startInstance(dir);
  const c = new Client(server.base);
  await c.setupAdmin();
  await c.post('/api/board/posts', { kind: 'notice', title: '기존 가상 자료 보존' });
  await c.put('/api/admin/ai/key', { provider: 'openai', key: 'fake-existing-key' });
  const oldKey = fs.readFileSync(path.join(dir, 'secret.key'));
  await server.stop();
  server = null;
  // 도입 전 설치 상태를 가짜 자료로 재현합니다.
  const old = new DatabaseSync(path.join(dir, 'dentalax.db'));
  old.prepare('DELETE FROM settings WHERE key = ?').run('instanceIdentity');
  old.close();
  fs.rmSync(path.join(dir, 'instance.json'));
  server = await startInstance(dir);
  c.base = server.base;
  assert.equal((await c.login('admin', 'Admin1234!')).status, 200);
  assert.equal((await c.get('/api/board/posts')).data.rows[0].title, '기존 가상 자료 보존');
  assert.equal((await c.get('/api/admin/ai')).data.keys.openai.readable, true);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'secret.key')), oldKey);
  assert.match((await c.get('/api/admin/backups')).data.instanceId, /^[a-f0-9-]{36}$/);
});

test('설정 ID 재사용과 손상 식별자 및 DB만 복제한 시작은 거부한다', { timeout: 30000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentalax-instance-invalid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(startInstance(path.join(dir, 'configured'), { DENTALAX_INSTANCE_ID: 'same-id' }), /instanceId/);
  const badDir = path.join(dir, 'malformed');
  fs.mkdirSync(badDir);
  fs.writeFileSync(path.join(badDir, 'instance.json'), '{"instanceId":"bad"}');
  await assert.rejects(startInstance(badDir), /instance.json/);
  const original = await startInstance(path.join(dir, 'original'));
  const c = new Client(original.base);
  await c.setupAdmin();
  const receipt = await original.stop();
  assert.equal(receipt.code, 0);
  const copied = path.join(dir, 'copied');
  fs.mkdirSync(copied);
  fs.copyFileSync(path.join(original.dataDir, 'dentalax.db'), path.join(copied, 'dentalax.db'));
  await assert.rejects(startInstance(copied), /식별자가 다릅니다/);
});
