/*
 * 이 파일이 하는 일: 실제 독립 프로세스로 로그인·가입·데모·기존 병원 자료의 분리를 검증합니다.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startInstance } = require('./helpers');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const executeFile = promisify(execFile);

class BrowserClient {
  constructor(base) { this.base = base; this.cookies = new Map(); this.csrf = null; }
  async request(method, url, body, extra = {}) {
    const headers = { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...extra };
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(this.base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const cookie of res.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=');
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const data = await res.json();
    if (data.csrfToken) this.csrf = data.csrfToken;
    return { status: res.status, data, headers: res.headers };
  }
}

test('가입과 데모는 기존 병원을 인수하지 않고 각 DB·세션을 유지한다', { timeout: 60000 }, async (t) => {
  // Given: 실제 데이터 대신 보존할 표식을 가진 기존 설치와 별도 한의원 진입 서버.
  const dir = fs.mkdtempSync(path.resolve(__dirname, '../tmp/login-demo-'));
  const env = { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a' };
  let server = await startInstance(dir, { ...env, DENTALAX_WORKSPACE_CHILD: 'true' });
  const owner = new BrowserClient(server.base);
  assert.equal((await owner.request('POST', '/api/auth/setup', {
    clinicName: '보존 병원', name: '기존 관리자', username: 'existing', password: 'Existing2026!', demo: false,
  })).status, 200);
  assert.equal((await owner.request('POST', '/api/board/posts', { kind: 'notice', title: '보존 표식' })).status, 201);
  await server.stop();
  server = await startInstance(dir, env);
  t.after(async () => { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const demo = new BrowserClient(server.base);
  const normal = new BrowserClient(server.base);

  // When: 전용 데모 로그인과 정상 회원가입을 각각 사용.
  const status = await demo.request('GET', '/api/auth/status');
  assert.equal(status.data.signupAvailable, true);
  assert.equal(status.data.user, null);
  assert.equal((await demo.request('POST', '/api/auth/setup', {})).status, 403);
  assert.equal((await demo.request('POST', '/api/auth/login', { username: 'demo', password: 'wrong' })).status, 401);
  const login = await demo.request('POST', '/api/auth/login', status.data.demoAccount);
  assert.equal(login.status, 200);
  const demoState = await demo.request('GET', '/api/auth/status');
  assert.equal(demoState.data.demoMode, true);
  assert.equal(demoState.data.setupRequired, false);
  const demoPosts = await demo.request('GET', '/api/board/posts');
  assert.ok(demoPosts.data.total >= 3);
  const signup = { clinicName: '새 한의원', name: '신규 관리자', username: 'newclinic', password: 'NewClinic2026!' };
  assert.equal((await normal.request('POST', '/api/auth/register', signup)).status, 200);

  // Then: 일반 가입은 starter만, 세션·자료·권한은 공유하지 않고 재진입·재시작도 보존.
  assert.equal((await normal.request('GET', '/api/auth/status')).data.demoMode, false);
  assert.equal((await normal.request('GET', '/api/board/posts')).data.total, 0);
  assert.equal((await normal.request('GET', '/api/admin/clinic')).data.name, signup.clinicName);
  assert.equal((await normal.request('POST', '/api/board/posts', { kind: 'notice', title: '신규 표식' })).status, 201);
  assert.equal((await demo.request('GET', '/api/board/posts')).data.total, demoPosts.data.total);
  const forged = new BrowserClient(server.base);
  forged.cookies = new Map(normal.cookies);
  for (const [key, value] of demo.cookies) if (key.startsWith('dx_workspace_')) forged.cookies.set(key, value);
  assert.equal((await forged.request('GET', '/api/board/posts')).status, 401);
  const noCsrf = new BrowserClient(server.base);
  noCsrf.cookies = new Map(normal.cookies);
  assert.equal((await noCsrf.request('POST', '/api/board/posts', { kind: 'notice', title: '차단' })).status, 403);
  const foreign = new BrowserClient(server.base);
  assert.equal((await foreign.request('POST', '/api/auth/register', { ...signup, username: 'foreign' },
    { origin: 'http://other.invalid' })).status, 403);
  assert.equal((await normal.request('POST', '/api/auth/logout', {})).status, 200);
  normal.csrf = null;
  assert.equal((await normal.request('GET', '/api/board/posts')).status, 401);
  assert.equal((await normal.request('POST', '/api/auth/login', signup)).status, 200);
  assert.equal((await normal.request('GET', '/api/board/posts')).data.total, 1);
  assert.equal((await new BrowserClient(server.base).request('POST', '/api/auth/register', signup)).status, 409);
  await server.stop();
  server = await startInstance(dir, env);
  normal.base = demo.base = server.base;
  assert.equal((await normal.request('GET', '/api/board/posts')).data.total, 1);
  assert.equal((await demo.request('GET', '/api/board/posts')).data.total, demoPosts.data.total);
  owner.base = server.base;
  assert.equal((await owner.request('POST', '/api/auth/login', { username: 'existing', password: 'Existing2026!' })).status, 200);
  assert.equal((await owner.request('GET', '/api/board/posts')).data.total, 1);
  const db = new DatabaseSync(path.join(dir, 'dentalax.db'), { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(db.prepare('SELECT title FROM posts').get().title, '보존 표식');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
  console.log('WORKSPACE_ISOLATION_PASS login/signup/demo/logout/reentry/restart/CSRF/forged-selector/existing-data');
});

async function reviewFixture(t, { existing = false } = {}) {
  const state = {
    dir: fs.mkdtempSync(path.resolve(__dirname, '../tmp/workspace-review-')),
    server: null,
    env: { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a' },
  };
  t.after(async () => {
    if (state.server) assert.equal((await state.server.stop()).code, 0);
    fs.rmSync(state.dir, { recursive: true, force: true });
  });
  if (existing) {
    state.server = await startInstance(state.dir, { ...state.env, DENTALAX_WORKSPACE_CHILD: 'true' });
    const owner = new BrowserClient(state.server.base);
    assert.equal((await owner.request('POST', '/api/auth/setup', {
      clinicName: '기존 병원', name: '기존 원장', username: 'existing', password: 'Existing2026!', demo: false,
    })).status, 200);
    assert.equal((await owner.request('POST', '/api/board/posts', { kind: 'notice', title: '루트 전용 기록' })).status, 201);
    assert.equal((await state.server.stop()).code, 0);
  }
  state.server = await startInstance(state.dir, state.env);
  return state;
}

const reviewSignup = (username) => ({
  clinicName: username + ' 한의원', name: '시험 원장', username, password: 'Clinic2026!',
});

for (const logout of [true, false]) test(`H1 같은 브라우저의 데모 ${logout ? '로그아웃 후' : '직접'} 기존 계정 로그인은 실제 병원으로 전환한다`, { timeout: 30000 }, async (t) => {
  // Given: 데모 공간을 선택하고 로그아웃한 기존 병원 사용자의 브라우저.
  const { server } = await reviewFixture(t, { existing: true });
  const browser = new BrowserClient(server.base);
  const demo = (await browser.request('GET', '/api/auth/status')).data.demoAccount;
  assert.equal((await browser.request('POST', '/api/auth/login', demo)).status, 200);
  if (logout) {
    assert.equal((await browser.request('POST', '/api/auth/logout', {})).status, 200);
    browser.csrf = null;
  }
  // When: 같은 쿠키 저장소에서 기존 계정으로 로그인.
  const login = await browser.request('POST', '/api/auth/login', { username: 'existing', password: 'Existing2026!' });
  // Then: 세션 생성과 공간 선택 삭제가 함께 도착하고 후속 조회도 기존 병원이다.
  assert.equal(login.status, 200);
  const cookies = login.headers.getSetCookie();
  assert.ok(cookies.some((value) => /^dx_session_[^=]+=.+/.test(value)));
  assert.ok(cookies.some((value) => /^dx_workspace_[^=]+=;/.test(value) && value.includes('Max-Age=0')));
  assert.equal((await browser.request('GET', '/api/auth/status')).data.user.username, 'existing');
  assert.equal((await browser.request('GET', '/api/board/posts')).data.rows[0].title, '루트 전용 기록');
});

test('H1 기존 계정의 로그인 실패는 선택을 해제하되 인증이나 기존 자료 접근을 허용하지 않는다', { timeout: 30000 }, async (t) => {
  // Given: 데모를 보고 있는 브라우저.
  const { server } = await reviewFixture(t, { existing: true });
  const browser = new BrowserClient(server.base);
  const demo = (await browser.request('GET', '/api/auth/status')).data.demoAccount;
  assert.equal((await browser.request('POST', '/api/auth/login', demo)).status, 200);
  // When: 기존 병원의 아이디에 틀린 비밀번호를 제출.
  const login = await browser.request('POST', '/api/auth/login', { username: 'existing', password: 'Wrong2026!' });
  // Then: 선택 해제 정책대로 처리하지만 로그인 성공이나 병원 자료로 혼동하지 않는다.
  assert.equal(login.status, 401);
  assert.ok(login.headers.getSetCookie().some((value) => /^dx_workspace_[^=]+=;/.test(value)));
  assert.equal((await browser.request('GET', '/api/auth/status')).data.user, null);
  assert.equal((await browser.request('GET', '/api/board/posts')).status, 401);
});

test('H2 직원은 선택 쿠키 없는 새 기기에서 첫 로그인과 비밀번호 변경을 할 수 있다', { timeout: 30000 }, async (t) => {
  // Given: 새 병원 관리자가 기존 사용자 API로 발급한 직원 계정.
  const { server } = await reviewFixture(t);
  const admin = new BrowserClient(server.base);
  assert.equal((await admin.request('POST', '/api/auth/register', reviewSignup('staff_owner'))).status, 200);
  const staff = { name: '시험 직원', role: 'staff', username: 'new_staff', password: 'Temporary2026!', jobTitle: '기타' };
  assert.equal((await admin.request('POST', '/api/admin/users', staff)).status, 201);
  const fresh = new BrowserClient(server.base);
  // When: 직원 자신의 아이디와 임시 비밀번호로 새 기기에서 로그인.
  const login = await fresh.request('POST', '/api/auth/login', staff);
  // Then: 본인 병원에서 임시 비밀번호 변경을 요구하고 변경 후 정상 이용한다.
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);
  assert.equal((await fresh.request('POST', '/api/auth/password', { current: staff.password, next: 'Changed2026!' })).status, 200);
  assert.equal((await fresh.request('GET', '/api/auth/status')).data.user.mustChangePassword, false);
  assert.equal((await fresh.request('GET', '/api/board/posts')).data.total, 0);
  const nextDevice = new BrowserClient(server.base);
  assert.equal((await nextDevice.request('POST', '/api/auth/login', { username: staff.username, password: 'Changed2026!' })).status, 200);
});

test('H2 변경된 관리자 아이디는 재시작 뒤 새 브라우저에서도 원래 공간을 찾는다', { timeout: 30000 }, async (t) => {
  // Given: 기존 관리 화면에서 자신의 로그인 아이디를 바꾸고 서버가 재시작됨.
  const state = await reviewFixture(t);
  const admin = new BrowserClient(state.server.base);
  assert.equal((await admin.request('POST', '/api/auth/register', reviewSignup('old_owner'))).status, 200);
  const user = (await admin.request('GET', '/api/auth/status')).data.user;
  assert.equal((await admin.request('PATCH', '/api/admin/users/' + user.id, { username: 'renamed_owner' })).status, 200);
  assert.equal((await state.server.stop()).code, 0);
  state.server = await startInstance(state.dir, state.env);
  // When: 쿠키가 전혀 없는 브라우저가 바뀐 아이디로 로그인.
  const fresh = new BrowserClient(state.server.base);
  const login = await fresh.request('POST', '/api/auth/login', { username: 'renamed_owner', password: 'Clinic2026!' });
  // Then: 새 공간을 만들지 않고 기존 병원과 계정으로 진입.
  assert.equal(login.status, 200);
  assert.equal((await fresh.request('GET', '/api/admin/clinic')).data.name, 'old_owner 한의원');
  assert.equal(fs.readdirSync(path.join(state.dir, 'workspaces')).length, 1);
});

test('H2 여러 병원에 같은 아이디가 있으면 새 기기는 임의의 병원으로 로그인하지 않는다', { timeout: 30000 }, async (t) => {
  // Given: 두 병원 관리자가 같은 아이디·임시 비밀번호를 가진 직원을 각각 발급.
  const { server } = await reviewFixture(t);
  const admins = [];
  for (const username of ['duplicate_a', 'duplicate_b']) {
    const admin = new BrowserClient(server.base);
    assert.equal((await admin.request('POST', '/api/auth/register', reviewSignup(username))).status, 200);
    assert.equal((await admin.request('POST', '/api/admin/users', {
      name: '동일 아이디 직원', role: 'staff', username: 'shared_staff', password: 'Temporary2026!', jobTitle: '기타',
    })).status, 201);
    admins.push(admin);
  }
  // When: 선택 쿠키 없는 새 기기가 중복 아이디로 로그인.
  const fresh = new BrowserClient(server.base);
  const result = await fresh.request('POST', '/api/auth/login', { username: 'shared_staff', password: 'Temporary2026!' });
  // Then: 모호함을 거부하며 세션도 발급하지 않음. 이미 선택한 병원에서는 기존 인증 사용.
  assert.equal(result.status, 409);
  assert.equal(result.headers.getSetCookie().length, 0);
  assert.equal((await fresh.request('GET', '/api/board/posts')).status, 401);
  assert.equal((await admins[1].request('POST', '/api/auth/logout', {})).status, 200);
  admins[1].csrf = null;
  assert.equal((await admins[1].request('POST', '/api/auth/login', { username: 'shared_staff', password: 'Temporary2026!' })).status, 200);
});

test('M1 앞뒤 공백으로 가입한 아이디는 정규 아이디로 새 기기에서 로그인된다', { timeout: 30000 }, async (t) => {
  // Given: 서버가 기존 스키마에 따라 공백을 정리하는 회원가입 입력.
  const { server, dir } = await reviewFixture(t);
  const browser = new BrowserClient(server.base);
  assert.equal((await browser.request('POST', '/api/auth/register', reviewSignup('  spaced_owner  '))).status, 200);
  // When: 쿠키 없는 새 기기에서 공백 없는 정상 아이디로 로그인.
  const fresh = new BrowserClient(server.base);
  const result = await fresh.request('POST', '/api/auth/login', { username: 'spaced_owner', password: 'Clinic2026!' });
  // Then: 저장된 계정과 공간 키가 일치하고 중복 가입으로 다른 공간을 만들 수 없음.
  assert.equal(result.status, 200);
  const key = require('node:crypto').createHash('sha256').update('spaced_owner').digest('hex');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'workspaces')), [key]);
  assert.equal((await new BrowserClient(server.base).request('POST', '/api/auth/register', reviewSignup('spaced_owner'))).status, 409);
});

test('M1 기존 계정과 새 공간 계정 모두 공백을 붙인 아이디로 새 기기에서 로그인된다', { timeout: 30000 }, async (t) => {
  // Given: 기존 병원 계정과 별도 가입 계정.
  const { server } = await reviewFixture(t, { existing: true });
  assert.equal((await new BrowserClient(server.base).request('POST', '/api/auth/register', reviewSignup('normal_owner'))).status, 200);
  // When: 양쪽 아이디에 공백을 붙여 각각 새 기기에서 로그인.
  for (const [username, password] of [[' existing ', 'Existing2026!'], [' normal_owner ', 'Clinic2026!']]) {
    const fresh = new BrowserClient(server.base);
    const login = await fresh.request('POST', '/api/auth/login', { username, password });
    // Then: 원래 인증 식별자와 같은 계정으로 진입.
    assert.equal(login.status, 200);
    assert.equal((await fresh.request('GET', '/api/auth/status')).data.user.username, username.trim());
  }
});

test('M1 예전 비정규 키 공간도 폴더를 이동하거나 자료를 지우지 않고 계정을 찾는다', { timeout: 30000 }, async (t) => {
  // Given: 초기 구현처럼 앞뒤 공백 원문의 해시 경로에 저장된 기존 공간.
  const state = await reviewFixture(t);
  const browser = new BrowserClient(state.server.base);
  assert.equal((await browser.request('POST', '/api/auth/register', reviewSignup('legacy_owner'))).status, 200);
  assert.equal((await browser.request('POST', '/api/board/posts', { kind: 'notice', title: '예전 공간 기록' })).status, 201);
  assert.equal((await state.server.stop()).code, 0);
  state.server = null;
  const keyFor = (username) => require('node:crypto').createHash('sha256').update(username).digest('hex');
  const regular = path.join(state.dir, 'workspaces', keyFor('legacy_owner'));
  const legacy = path.join(state.dir, 'workspaces', keyFor(' legacy_owner '));
  fs.renameSync(regular, legacy);
  state.server = await startInstance(state.dir, state.env);
  // When: 정상 아이디로 새 브라우저에서 로그인.
  const fresh = new BrowserClient(state.server.base);
  const result = await fresh.request('POST', '/api/auth/login', { username: 'legacy_owner', password: 'Clinic2026!' });
  // Then: 원래 비정규 경로와 자료를 보존하고 중복 공간을 만들지 않는다.
  assert.equal(result.status, 200);
  assert.equal((await fresh.request('GET', '/api/board/posts')).data.rows[0].title, '예전 공간 기록');
  assert.equal(fs.existsSync(legacy), true);
  assert.equal(fs.existsSync(regular), false);
});

test('M2 다시 열린 자식 앱은 자기 병원만 자동 백업하고 다른 공간은 섞지 않는다', { timeout: 30000 }, async (t) => {
  // Given: 서로 다른 기록과 오늘 즉시 실행 가능한 기존 백업 설정을 가진 두 병원.
  const state = await reviewFixture(t, { existing: true });
  const locations = [];
  for (const username of ['backup_a', 'backup_b']) {
    const admin = new BrowserClient(state.server.base);
    assert.equal((await admin.request('POST', '/api/auth/register', reviewSignup(username))).status, 200);
    assert.equal((await admin.request('POST', '/api/board/posts', { kind: 'notice', title: username + ' 전용' })).status, 201);
    assert.equal((await admin.request('PUT', '/api/admin/backups/settings', { hour: 0, minute: 0, keep: 30 })).status, 200);
    locations.push({ username, cookies: new Map(admin.cookies) });
  }
  assert.equal((await state.server.stop()).code, 0);
  state.server = null;
  // 고정 지연이나 시각 대기 대신 기존 스케줄러의 시작 tick이 항상 due가 되도록 설정했다.
  // When: 실제 자식 앱을 새로 시작하고 준비 응답을 받는다.
  state.server = await startInstance(state.dir, state.env);
  for (const { username, cookies } of locations) {
    const client = new BrowserClient(state.server.base);
    client.cookies = cookies;
    assert.equal((await client.request('GET', '/api/auth/status')).status, 200);
    // Then: 준비된 앱의 자동 백업은 자기 기록과 자기 병원 식별자만 가진다.
    const key = require('node:crypto').createHash('sha256').update(username).digest('hex');
    const ownDir = path.join(state.dir, 'workspaces', key);
    const backups = fs.existsSync(path.join(ownDir, 'backups')) ? fs.readdirSync(path.join(ownDir, 'backups')) : [];
    assert.equal(backups.filter((name) => name.endsWith('_auto.db')).length, 1);
    const file = backups.find((name) => name.endsWith('_auto.db'));
    const db = new DatabaseSync(path.join(ownDir, 'backups', file), { readOnly: true });
    assert.deepEqual(db.prepare('SELECT title FROM posts').all().map((row) => row.title), [username + ' 전용']);
    const identity = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get('instanceIdentity').value);
    assert.equal(identity.instanceId, JSON.parse(fs.readFileSync(path.join(ownDir, 'instance.json'))).instanceId);
    db.close();
  }
  assert.equal(fs.existsSync(path.join(state.dir, 'backups')), false);
});

test('F01 공개 데모는 키 저장을 거부하고 별도 예시 병원만 암호화 키·사용량·예산을 가진다', { timeout: 30000 }, async (t) => {
  // Given: 운영 자료와 무관한 진입 서버와 실제 생성 도구로 준비한 별도 시험 병원.
  const state = await reviewFixture(t);
  const credentialDir = fs.mkdtempSync(path.resolve(__dirname, '../tmp/f01-credentials-'));
  t.after(() => fs.rmSync(credentialDir, { recursive: true, force: true }));
  const credentialsFile = path.join(credentialDir, 'owner.json');
  const script = path.resolve(__dirname, '../scripts/prepare-f01-owner-workspace.js');
  const args = ['--disable-warning=ExperimentalWarning', script, '--data-dir', state.dir, '--credentials-file', credentialsFile];
  const prepared = await executeFile(process.execPath, args, { timeout: 20000 });
  assert.equal(prepared.stdout.trim(), 'F01_OWNER_WORKSPACE_READY');
  assert.equal(fs.statSync(credentialsFile).mode & 0o777, 0o600);
  const credentials = JSON.parse(fs.readFileSync(credentialsFile, 'utf8'));
  assert.equal((prepared.stdout + prepared.stderr).includes(credentials.password), false);
  // 같은 파일을 지정한 재실행은 새 공간을 더 만들거나 기존 계정을 덮어쓰지 않는다.
  const dirsBefore = fs.readdirSync(path.join(state.dir, 'workspaces'));
  await assert.rejects(executeFile(process.execPath, args, { timeout: 20000 }), (error) => {
    assert.equal(error.code, 1);
    assert.equal((error.stdout + error.stderr).includes(credentials.password), false);
    return true;
  });
  assert.deepEqual(fs.readdirSync(path.join(state.dir, 'workspaces')), dirsBefore);
  const publicDemo = new BrowserClient(state.server.base);
  const demoAccount = (await publicDemo.request('GET', '/api/auth/status')).data.demoAccount;
  assert.equal((await publicDemo.request('POST', '/api/auth/login', demoAccount)).status, 200);
  const privateOwner = new BrowserClient(state.server.base);
  assert.equal((await privateOwner.request('POST', '/api/auth/login', credentials)).status, 200);
  assert.equal((await privateOwner.request('GET', '/api/auth/status')).data.demoMode, false);
  assert.equal((await publicDemo.request('GET', '/api/auth/status')).data.demoMode, true);
  const publicPosts = (await publicDemo.request('GET', '/api/board/posts')).data;
  const privatePosts = (await privateOwner.request('GET', '/api/board/posts')).data;
  assert.ok(publicPosts.total >= 3);
  assert.deepEqual(privatePosts.rows.map((row) => row.title), publicPosts.rows.map((row) => row.title));
  const publicAi = (await publicDemo.request('GET', '/api/admin/ai')).data;
  const privateAi = (await privateOwner.request('GET', '/api/admin/ai')).data;
  assert.equal(publicAi.apiKeyEntryAllowed, false);
  assert.equal(privateAi.apiKeyEntryAllowed, true);
  assert.equal(privateAi.settings.budgetAction, 'block');
  assert.ok(privateAi.settings.monthlyBudgetKrw > 0);

  // When: 같은 가짜 키로 공개·전용 공간의 실제 HTTP 저장 경계를 사용한다. 공급자 호출은 하지 않는다.
  const fakeKey = 'sk-F01-NOT-A-REAL-KEY-1234';
  for (const [method, url, body] of [
    ['PUT', '/api/admin/ai/key', { provider: 'openai', key: fakeKey }],
    ['PUT', '/api/admin/AI/key/', { provider: 'openai', key: fakeKey }],
    ['DELETE', '/api/admin/ai/key/openai', {}],
    ['PUT', '/api/admin/ai', { ...publicAi.settings, provider: 'openai' }],
    ['POST', '/api/admin/ai/test', { provider: 'openai' }],
    ['POST', '/api/admin/backups/upload', {}],
    ['POST', '/api/admin/backups/example.db/restore', {}],
    ['POST', '/api/admin/BACKUPS/example.db/RESTORE/', {}],
  ]) assert.equal((await publicDemo.request(method, url, body)).status, 403);
  const saved = await privateOwner.request('PUT', '/api/admin/ai/key', { provider: 'openai', key: fakeKey });

  // Then: 저장은 전용 DB에서만 기존 AES-GCM 경로로 처리하며 응답에 키가 없다.
  assert.equal(saved.status, 200);
  assert.equal(saved.data.keys.openai.readable, true);
  assert.equal(JSON.stringify(saved.data).includes(fakeKey), false);
  const ownDb = new DatabaseSync(path.join(credentials.workspaceDir, 'dentalax.db'));
  try {
    const row = ownDb.prepare('SELECT * FROM secrets WHERE name = ?').get('ai_key_openai');
    const crypto = require('node:crypto');
    const master = Buffer.from(fs.readFileSync(path.join(credentials.workspaceDir, 'secret.key'), 'utf8').trim(), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', master, Buffer.from(row.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
    assert.equal(Buffer.concat([decipher.update(Buffer.from(row.ciphertext, 'base64')), decipher.final()]).toString(), fakeKey);
    ownDb.prepare("INSERT INTO ai_usage (at, feature, provider, model, input_tokens, output_tokens, cost_usd, cost_krw, status) VALUES (?, 'board.polish', 'openai', 'fixture', 12, 7, 1, 50000, 'ok')")
      .run(new Date().toISOString());
  } finally { ownDb.close(); }
  assert.equal((await privateOwner.request('GET', '/api/admin/usage')).data.total.inputTokens, 12);
  assert.equal((await publicDemo.request('GET', '/api/admin/usage')).data.total.inputTokens, 0);
  const publicKey = require('node:crypto').createHash('sha256').update(demoAccount.username).digest('hex');
  const publicDb = new DatabaseSync(path.join(state.dir, 'workspaces', publicKey, 'dentalax.db'), { readOnly: true });
  try { assert.equal(publicDb.prepare('SELECT COUNT(*) AS n FROM secrets').get().n, 0); } finally { publicDb.close(); }
  // 이미 예산을 넘긴 합성 사용량을 넣어 외부 전송 전에 기존 hard-stop이 작동함을 확인한다.
  assert.equal((await privateOwner.request('PUT', '/api/admin/ai', { ...privateAi.settings, provider: 'openai' })).status, 200);
  const blocked = await privateOwner.request('POST', '/api/ai/run', {
    feature: 'board.polish', input: { kind: 'notice', text: '회의 안내' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.error.kind, 'budget');
  // 공개 공간의 선택자만 훔쳐 붙여도 전용 세션을 공개 관리자 세션으로 쓸 수 없다.
  const forged = new BrowserClient(state.server.base);
  forged.cookies = new Map(privateOwner.cookies);
  for (const [name, value] of publicDemo.cookies) if (name.startsWith('dx_workspace_')) forged.cookies.set(name, value);
  assert.equal((await forged.request('GET', '/api/admin/ai')).status, 401);
  assert.equal((await state.server.stop()).code, 0);
  state.server = await startInstance(state.dir, state.env);
  privateOwner.base = publicDemo.base = state.server.base;
  assert.equal((await privateOwner.request('GET', '/api/admin/ai')).data.keys.openai.readable, true);
  assert.equal((await publicDemo.request('GET', '/api/admin/ai')).data.apiKeyEntryAllowed, false);
  console.log('F01_PASS public-denial/private-seed/encrypted-key/usage-isolation/budget-stop/restart/credential-mode600');
});

test('B1 일반 병원의 직원 생성과 아이디 변경은 공개 예약 아이디를 거절한다', { timeout: 30000 }, async (t) => {
  // Given: 공개 공간과 별개로 가입한 병원.
  const { server } = await reviewFixture(t);
  const owner = new BrowserClient(server.base);
  const demoAccount = (await owner.request('GET', '/api/auth/status')).data.demoAccount;
  assert.equal((await owner.request('POST', '/api/auth/register', reviewSignup('reserved_owner'))).status, 200);
  const user = (await owner.request('GET', '/api/auth/status')).data.user;
  // When: 직원 생성과 기존 관리자 변경에 같은 공개 아이디를 지정.
  const created = await owner.request('POST', '/api/admin/users', {
    name: '예약 이름 직원', username: demoAccount.username, password: demoAccount.password, jobTitle: '기타',
  });
  const renamed = await owner.request('PATCH', '/api/admin/users/' + user.id, { username: demoAccount.username });
  // Then: 두 경계가 거절하고 기존 사용자와 이름은 보존한다.
  assert.equal(created.status, 400);
  assert.equal(renamed.status, 400);
  assert.equal((await owner.request('GET', '/api/auth/status')).data.user.username, 'reserved_owner');
  assert.equal((await owner.request('GET', '/api/admin/users')).data.users.some((u) => u.username === demoAccount.username), false);
});

for (const publicCreated of [false, true]) test(`B1 공개 공간 ${publicCreated ? '계정명 변경' : '미생성'} 때도 같은 이름의 다른 공간으로 로그인하지 않는다`, { timeout: 30000 }, async (t) => {
  // Given: 다른 공간에 복원 등으로 공개 아이디·비밀번호가 들어간 기존 자료.
  const state = await reviewFixture(t);
  const owner = new BrowserClient(state.server.base);
  const demoAccount = (await owner.request('GET', '/api/auth/status')).data.demoAccount;
  assert.equal((await owner.request('POST', '/api/auth/register', reviewSignup('collision_owner'))).status, 200);
  if (publicCreated) {
    const publicBrowser = new BrowserClient(state.server.base);
    assert.equal((await publicBrowser.request('POST', '/api/auth/login', demoAccount)).status, 200);
    const user = (await publicBrowser.request('GET', '/api/auth/status')).data.user;
    assert.equal((await publicBrowser.request('PATCH', '/api/admin/users/' + user.id, { username: 'renamed_public' })).status, 200);
  }
  assert.equal((await state.server.stop()).code, 0);
  state.server = null;
  const key = require('node:crypto').createHash('sha256').update('collision_owner').digest('hex');
  const restored = new DatabaseSync(path.join(state.dir, 'workspaces', key, 'dentalax.db'));
  try {
    restored.prepare('UPDATE users SET username = ?, password_hash = ? WHERE username = ?')
      .run(demoAccount.username, require('../server/core/auth').hashPassword(demoAccount.password), 'collision_owner');
  } finally { restored.close(); }
  state.server = await startInstance(state.dir, state.env);
  const fresh = new BrowserClient(state.server.base);
  for (const [name, value] of owner.cookies) if (name.startsWith('dx_workspace_')) fresh.cookies.set(name, value);
  // When: 공개 자격증명으로 로그인하되 다른 공간의 선택 쿠키도 들어 있음.
  const login = await fresh.request('POST', '/api/auth/login', demoAccount);
  // Then: 고정 공개 공간만 인증하며 그 계정이 바뀌었으면 실패한다.
  assert.equal(login.status, publicCreated ? 401 : 200);
  const ai = await fresh.request('GET', '/api/admin/ai');
  assert.equal(ai.status, publicCreated ? 401 : 200);
  if (!publicCreated) {
    assert.equal(ai.data.apiKeyEntryAllowed, false);
    assert.equal((await fresh.request('GET', '/api/auth/status')).data.demoMode, true);
  }
});
