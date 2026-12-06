// 이 파일이 하는 일: 가짜 자료로 로컬 백업 복원과 자료 보존을 확인합니다.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const http = require('node:http');
const { Client } = require('./helpers');

const root = path.resolve(process.env.P6_U_PROJECT_ROOT || path.join(__dirname, '..'));
const evidence = path.resolve(process.env.P6_U_EVIDENCE || path.join(root, '.omo/evidence/hanuiwon-a-20261019/run/p6-u'));
fs.mkdirSync(evidence, { recursive: true });

function command(args, env = {}, cwd = root, executable = process.execPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, executable === process.execPath ? ['--disable-warning=ExperimentalWarning', ...args] : args, {
      cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      console.log(JSON.stringify({ command: [executable, ...args], cwd, env, code, signal, stdout, stderr }));
      resolve({ code, signal, stdout, stderr });
    });
  });
}

test('CLI help and invalid arguments never initialize a data directory', async (t) => {
  // Given: a nonexistent target, with no application imports in this process.
  const dir = fs.mkdtempSync(path.join(evidence, 'arguments-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  const env = { DENTALAX_DATA_DIR: data, DENTALAX_PORT: '5440', DENTALAX_HOST: '127.0.0.1' };
  // When: real child processes request help or malformed options.
  const help = await command(['scripts/restore-backup.js', '--help'], env);
  assert.equal(help.code, 0, help.stderr);
  for (const args of [[], ['--unknown'], ['--file'], ['--file', 'missing.db'],
    ['--file', 'missing.db', '--confirm', 'bad'], ['--help', '--unknown'],
    ['--file', 'a', '--file', 'b', '--confirm', 'bad']]) {
    const result = await command(['scripts/restore-backup.js', ...args], env);
    // Then: failure is observable, no success record and no target mutation.
    assert.notEqual(result.code, 0);
    assert.equal(result.stdout.includes('"ok":true'), false);
    assert.equal(fs.existsSync(data), false);
  }
  assert.equal(fs.existsSync(data), false);
});

async function server(dataDir, port) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    const { init, createApp } = require('./server/app');
    init();
    const server = createApp().listen(${port}, '127.0.0.1', () => process.send('ready'));
    server.on('error', (e) => { console.error(e); process.exit(1); });
    process.on('SIGTERM', () => server.close(() => {
      require('./server/core/db').close(); process.exit(0);
    }));
  `], {
    cwd: root, env: { ...process.env, ...targetEnv(dataDir, port) },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    exited.then((result) => reject(new Error(`Server exited before ready: ${JSON.stringify(result)} ${log}`)));
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  try { await ready; } finally { clearTimeout(timer); }
  console.log(JSON.stringify({ serverReady: true, pid: child.pid, port, dataDir }));
  return {
    client: new Client(`http://127.0.0.1:${port}`),
    async stop() {
      const deadline = setTimeout(() => child.kill('SIGKILL'), 10000);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const result = await exited;
      clearTimeout(deadline);
      console.log(JSON.stringify({ serverExit: true, pid: child.pid, port, ...result, log }));
      assert.deepEqual(result, { code: 0, signal: null });
    },
  };
}

function targetEnv(dataDir, port = 5440) {
  return { DENTALAX_DATA_DIR: dataDir, DENTALAX_PORT: String(port), DENTALAX_HOST: '127.0.0.1', DENTALAX_OPEN_BROWSER: 'false' };
}

function sql(file, fn, readOnly = false) {
  const db = new DatabaseSync(file, { readOnly });
  try { return fn(db); } finally { db.close(); }
}

function hash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function snapshot(file) {
  return sql(file, (db) => Object.fromEntries([
    'posts', 'documents', 'files', 'onboarding_templates', 'onboarding_template_items',
    'onboarding_runs', 'onboarding_run_items', 'onboarding_checks',
  ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map((row) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? crypto.createHash('sha256').update(v).digest('hex') : v]))
  )]).concat([['settings', db.prepare("SELECT * FROM settings WHERE key IN ('clinic','profile','defaultsBootstrap','instanceIdentity') ORDER BY key").all()
    // An identity-less legacy backup acquires its identity now, not at the old timestamp.
    .map((row) => row.key === 'instanceIdentity' ? { key: row.key, value: row.value } : row)]])), true);
}

async function accepted(client, method, route, body, status = 200) {
  const response = await client.req(method, route, body);
  console.log('HTTP_STATUS ' + JSON.stringify({ method, route, status: response.status }));
  assert.equal(response.status, status, JSON.stringify(response.data));
  return response.data;
}

async function observe(client, ids) {
  const ai = await accepted(client, 'GET', '/api/admin/ai');
  const values = {
    post: await accepted(client, 'GET', `/api/board/posts/${ids.post}`),
    doc: await accepted(client, 'GET', `/api/documents/docs/${ids.doc}`),
    attachment: String(await accepted(client, 'GET', `/api/documents/files/${ids.file}/download`)),
    form: await accepted(client, 'GET', `/api/documents/files/${ids.file}/preview`),
    clinic: await accepted(client, 'GET', '/api/admin/clinic'),
    onboarding: await accepted(client, 'GET', `/api/hr/onboarding/runs/${ids.run}`),
    search: await accepted(client, 'GET', '/api/assistant/search?q=' + encodeURIComponent('가상복원약속')),
    localKey: { saved: ai.keys.openai.saved, readable: ai.keys.openai.readable },
  };
  assert.ok(values.search.results.some((r) => r.title === '가상복원약속 매뉴얼'));
  console.log('HTTP_VALUES ' + JSON.stringify(values));
  return values;
}

test('offline CLI uses shared validation, rollback, migration and fresh login', { timeout: 180000 }, async (t) => {
  // Given: real local servers, fake business records and a DB-only backup.
  const dir = fs.mkdtempSync(path.join(evidence, 'recovery-'));
  const dataDir = path.join(dir, 'a'), foreignDir = path.join(dir, 'b');
  const file = path.join(dataDir, 'dentalax.db');
  let a, b;
  t.after(async () => {
    if (a) await a.stop();
    if (b) await b.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('CLEANUP ' + JSON.stringify({ dir, removed: !fs.existsSync(dir), ports: [5440, 5441] }));
  });
  a = await server(dataDir, 5440);
  const client = a.client;
  await client.setupAdmin({ profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } });
  const post = await accepted(client, 'POST', '/api/board/posts', { kind: 'notice', title: '가상 보존 공지', body: '가상 업무 원문' }, 201);
  const doc = await accepted(client, 'POST', '/api/documents/docs', {
    kind: '업무 매뉴얼', title: '가상복원약속 매뉴얼', content: '# 가상복원약속\n가상복원약속 절차를 보존하고 검색합니다.', includeInKb: true, status: 'final',
  }, 201);
  const attachmentText = '가상 서식 첨부 원문\n가상 항목,수량\n가상 장갑,3\n';
  const attachment = await accepted(client, 'POST', '/api/documents/files', {
    name: '가상 보존 서식.csv', category: '서식', mime: 'text/csv', data: Buffer.from(attachmentText).toString('base64'), description: '가상 첨부 보존',
  }, 201);
  await accepted(client, 'PUT', '/api/admin/clinic', { name: '가상 보존 한의원', hours: '가상 편집 운영시간', insuranceNote: '가상 편집 안내' });
  await accepted(client, 'PUT', '/api/admin/ai/key', { provider: 'openai', key: 'fake-p6-u-local-only-key' });
  const template = await accepted(client, 'POST', '/api/hr/onboarding/templates', { name: '가상 보존 온보딩' }, 201);
  await accepted(client, 'POST', `/api/hr/onboarding/templates/${template.id}/items`, {
    items: [{ title: '가상 첫날 확인', phase: '첫날' }, { title: '가상 첫주 확인', phase: '첫 주' }],
  }, 201);
  const users = await accepted(client, 'GET', '/api/admin/users');
  const adminId = users.users.find((u) => u.username === 'admin').id;
  const run = await accepted(client, 'POST', '/api/hr/onboarding/runs', { userId: adminId, templateId: template.id, startDate: '2026-10-19' }, 201);
  await accepted(client, 'PUT', `/api/hr/onboarding/runs/${run.id}/checks/${run.phases[0].items[0].id}`, { done: true, note: '가상 완료 기록' });
  const ids = { post: post.id, doc: doc.id, file: attachment.id, run: run.id };
  const expected = await observe(client, ids);
  const identity = (await accepted(client, 'GET', '/api/admin/backups')).instanceId;
  const backupInfo = await accepted(client, 'POST', '/api/admin/backups', {}, 201);
  const backup = path.join(dataDir, 'backups', backupInfo.name);
  const args = (candidate = backup, extra = []) => ['scripts/restore-backup.js', '--file', candidate, '--confirm', identity, ...extra];
  const env = targetEnv(dataDir);

  await t.test('active target is refused before any DB write', async () => {
    const before = hash(file);
    const result = await command(args(), env);
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.stderr).code, 'SERVER_RUNNING');
    assert.equal(hash(file), before);
  });
  await a.stop(); a = null;
  const saved = snapshot(file);
  fs.writeFileSync(path.join(evidence, 'saved-business.json'), JSON.stringify(saved, null, 2));
  const identityHash = hash(path.join(dataDir, 'instance.json'));
  const localKeyHash = hash(path.join(dataDir, 'secret.key'));

  await t.test('production locked update preserves fake DB and installed exact versions', async () => {
    if (process.env.P6_U_LOCKED_INSTALL === '1') {
      const lockHash = hash(path.join(root, 'package-lock.json'));
      const configHash = hash(path.join(root, 'config.json'));
      const before = hash(file);
      const result = await command(['ci', '--offline', '--omit=dev', '--no-audit', '--no-fund'], {}, root, 'npm');
      assert.equal(result.code, 0, result.stderr);
      assert.equal(hash(file), before);
      assert.equal(hash(path.join(root, 'package-lock.json')), lockHash);
      assert.equal(hash(path.join(root, 'config.json')), configHash);
      assert.equal(hash(path.join(dataDir, 'instance.json')), identityHash);
      assert.equal(hash(path.join(dataDir, 'secret.key')), localKeyHash);
      const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
      const versions = Object.entries(lock.packages).filter(([name, info]) => name && !info.dev).map(([name, info]) => {
        const actual = JSON.parse(fs.readFileSync(path.join(root, name, 'package.json'))).version;
        assert.equal(actual, info.version, name);
        return { name, locked: info.version, installed: actual };
      });
      fs.writeFileSync(path.join(evidence, 'installed-production-versions.json'), JSON.stringify({ lockHash, versions }, null, 2));
      console.log('LOCKED_VERSIONS ' + JSON.stringify({ count: versions.length, lockHash, mismatches: 0 }));
    }
    assert.deepEqual(snapshot(file), saved);
    a = await server(dataDir, 5440);
    await a.client.login('admin', 'Admin1234!');
    assert.deepEqual(await observe(a.client, ids), expected);
    await a.stop(); a = null;
  });

  async function refused(candidate, extra = [], expectedStatus) {
    const before = hash(file);
    const result = await command(args(candidate, extra), env);
    assert.equal(result.code, 1);
    assert.equal(result.stdout.includes('"ok":true'), false);
    if (expectedStatus) assert.equal(JSON.parse(result.stderr).status, expectedStatus);
    assert.equal(hash(file), before);
  }
  await t.test('wrong confirmation and same target are refused without mutation', async () => {
    const before = hash(file);
    const wrong = await command(['scripts/restore-backup.js', '--file', backup, '--confirm', crypto.randomUUID()], env);
    assert.equal(wrong.code, 1);
    assert.equal(hash(file), before);
    await refused(file);
  });
  await t.test('malformed and future schema candidates leave target unchanged', async () => {
    const malformed = path.join(dir, 'malformed.db');
    fs.writeFileSync(malformed, 'not a sqlite database');
    await refused(malformed, [], 400);
    const future = path.join(dir, 'future.db');
    fs.copyFileSync(backup, future);
    sql(future, (db) => db.prepare('INSERT INTO _migrations VALUES (?,?)').run('future_999', '2026-10-19'));
    await refused(future, ['--migrate-older', '--legacy-confirmation', identity], 409);
  });
  await t.test('a dirty WAL database is not mistaken for a complete backup', async () => {
    const dirty = path.join(dir, 'dirty.db');
    fs.copyFileSync(backup, dirty);
    const db = new DatabaseSync(dirty);
    try {
      db.exec("PRAGMA journal_mode=WAL; UPDATE posts SET body='가상 미체크포인트 변경'");
      assert.ok(fs.existsSync(dirty + '-wal'));
      const before = hash(file);
      const result = await command(args(dirty), env);
      assert.equal(result.code, 1);
      assert.equal(JSON.parse(result.stderr).code, 'BACKUP_IN_USE');
      assert.equal(hash(file), before);
    } finally { db.close(); }
  });
  await t.test('other hospital cannot be overridden by either confirmation', async () => {
    b = await server(foreignDir, 5441);
    await b.client.setupAdmin();
    await b.stop(); b = null;
    await refused(path.join(foreignDir, 'dentalax.db'), ['--migrate-older', '--legacy-confirmation', identity], 409);
  });
  const older = path.join(dir, 'older.db');
  fs.copyFileSync(backup, older);
  sql(older, (db) => db.prepare('DELETE FROM _migrations WHERE id=?').run('expenses_002'));
  await t.test('old schema needs explicit migration and missing owner needs separate confirmation', async () => {
    await refused(older, [], 409);
    const legacy = path.join(dir, 'legacy.db');
    fs.copyFileSync(older, legacy);
    sql(legacy, (db) => db.prepare("DELETE FROM settings WHERE key='instanceIdentity'").run());
    await refused(legacy, ['--migrate-older'], 409);
    const result = await command(args(legacy, ['--migrate-older', '--legacy-confirmation', identity]), env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, true);
    assert.deepEqual(snapshot(file), saved);
    assert.equal(sql(file, (db) => db.prepare("SELECT COUNT(*) n FROM _migrations WHERE id='expenses_002'").get().n, true), 1);
  });
  await t.test('real migration failure rolls back and original login attachment search work', async () => {
    const failing = path.join(dir, 'migration-failure.db');
    fs.copyFileSync(older, failing);
    sql(failing, (db) => db.exec("CREATE TRIGGER p6_u_fail BEFORE INSERT ON expense_categories BEGIN SELECT RAISE(ABORT,'controlled migration failure'); END"));
    const before = snapshot(file);
    const result = await command(args(failing, ['--migrate-older']), env);
    assert.equal(result.code, 1);
    assert.equal(result.stdout.includes('"ok":true'), false);
    const failure = JSON.parse(result.stderr.trim().split('\n').at(-1));
    assert.equal(failure.kind, 'restore_failed');
    assert.equal(failure.restoreRolledBack, true);
    assert.ok(fs.existsSync(path.join(dataDir, 'backups', failure.preRestoreBackup)));
    assert.deepEqual(snapshot(file), before);
    assert.deepEqual(snapshot(file), saved);
    a = await server(dataDir, 5440);
    await accepted(a.client, 'POST', '/api/auth/login', { username: 'admin', password: 'Admin1234!' });
    assert.deepEqual(await observe(a.client, ids), expected);
    await a.stop(); a = null;
  });

  // When: a real local invocation restores after the current DB was changed.
  a = await server(dataDir, 5440);
  await a.client.login('admin', 'Admin1234!');
  const oldCookie = a.client.cookie;
  await accepted(a.client, 'PATCH', `/api/documents/docs/${ids.doc}`, { content: '복원 후에는 없어야 할 가상 변경' });
  await accepted(a.client, 'PUT', '/api/admin/clinic', { name: '복원 후 없어질 가상 이름' });
  await a.stop(); a = null;
  await t.test('successful offline restore discards stale sessions and returns original records', async () => {
    const result = await command(args(), env);
    assert.equal(result.code, 0, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.equal(response.ok, true);
    assert.equal(response.reloginRequired, true);
    assert.ok(fs.existsSync(path.join(dataDir, 'backups', response.preRestoreBackup)));
    assert.deepEqual(snapshot(file), saved);
    assert.equal(hash(path.join(dataDir, 'instance.json')), identityHash);
    assert.equal(hash(path.join(dataDir, 'secret.key')), localKeyHash);
    a = await server(dataDir, 5440);
    a.client.cookie = oldCookie;
    assert.equal((await a.client.get('/api/board/posts')).status, 401);
    await accepted(a.client, 'POST', '/api/auth/login', { username: 'admin', password: 'Admin1234!' });
    assert.deepEqual(await observe(a.client, ids), expected);
    await a.stop(); a = null;
  });
  if (process.env.P6_U_LARGE === '1') {
    await t.test('valid sparse SQLite above web 500MiB limit restores through file path', { timeout: 90000 }, async () => {
      const large = path.join(dir, 'large.db');
      fs.copyFileSync(backup, large);
      fs.truncateSync(large, 501 * 1024 * 1024);
      const bytes = fs.statSync(large).size;
      assert.ok(bytes > 500 * 1024 * 1024);
      assert.equal(Object.values(sql(large, (db) => db.prepare('PRAGMA quick_check').get(), true))[0], 'ok');
      a = await server(dataDir, 5440);
      await a.client.login('admin', 'Admin1234!');
      const status = await new Promise((resolve, reject) => {
        const req = http.request('http://127.0.0.1:5440/api/admin/backups/upload', {
          method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes),
            cookie: a.client.cookie, 'x-csrf-token': a.client.csrf },
        }, (res) => { res.resume(); resolve(res.statusCode); input.destroy(); req.destroy(); });
        const input = fs.createReadStream(large);
        input.once('error', (error) => req.destroy(error));
        req.once('error', reject);
        req.setTimeout(30000, () => req.destroy(new Error('web boundary timeout')));
        input.pipe(req);
      });
      assert.equal(status, 413);
      console.log('LARGE_WEB ' + JSON.stringify({ bytes, status, method: 'actual streamed SQLite upload, no whole-file buffer', allocatedBytes: fs.statSync(large).blocks * 512 }));
      await a.stop(); a = null;
      const result = await command(args(large), env);
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(snapshot(file), saved);
      a = await server(dataDir, 5440);
      await accepted(a.client, 'POST', '/api/auth/login', { username: 'admin', password: 'Admin1234!' });
      assert.deepEqual(await observe(a.client, ids), expected);
      console.log('LARGE_LOCAL ' + JSON.stringify({ sourceBytes: bytes, targetBytes: fs.statSync(file).size, status: 'restored', quickCheck: 'ok' }));
      await a.stop(); a = null;
      fs.rmSync(large);
    });
  }
  // Then: all successful paths preserve business values and leave no child/listener/fixture.
  const restored = snapshot(file);
  assert.deepEqual(restored, saved);
  fs.writeFileSync(path.join(evidence, 'restored-business.json'), JSON.stringify(restored, null, 2));
});
