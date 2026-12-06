/* 이 파일이 하는 일: 공통 분류의 ID·보관·권한·최초 기본값 보존을 실제 API와 DB에서 확인합니다. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, Client, makeUser } = require('./helpers');
const store = require('../server/modules/catalogs/store');
const db = require('../server/core/db');
let s, staff, manager;
before(async () => {
  s = await startServer();
  s.admin = new Client(s.base);
  await s.admin.setupAdmin();
  staff = (await makeUser(s.admin, { name: '가상분류직원', username: 'catalogstaff', role: 'staff' })).client;
  manager = (await makeUser(s.admin, { name: '가상분류실장', username: 'catalogmanager', role: 'manager' })).client;
});
after(async () => s && s.close());
const url = (scope, id) => '/api/catalogs/' + scope + (id === undefined ? '' : '/' + encodeURIComponent(id));

test('정확히 12계열, 지출 숫자 정본과 비지출 고정 의미를 구분한다', async () => {
  assert.equal(store.SCOPES.length, 12);
  assert.equal(Object.keys(store.LEGACY).length, 11);
  for (const scope of store.SCOPES) {
    const r = await manager.get(url(scope));
    assert.equal(r.status, 200, scope);
    assert.ok(r.data.rows.length > 0);
    assert.ok(r.data.rows.every((x) => x.scope === scope && x.active && x.known));
    assert.ok(r.data.rows.every((x) => typeof x.id === (scope === 'expenses.category' ? 'number' : 'string')));
  }
  assert.equal(store.describe('facility.equipment', '멸균기').semanticKey, '멸균기');
});

test('이름과 순서 변경·보관 후 ID와 역사값을 보존하고 새 선택은 거절한다', async () => {
  const r = await manager.post(url('facility.equipment'), { name: '가상분류', sort: 12 });
  assert.equal(r.status, 201);
  const id = r.data.id;
  assert.match(id, /^c_[0-9a-f-]{36}$/);
  assert.equal(r.data.semanticKey, null);
  const update = await manager.patch(url('facility.equipment', id), { name: '가상수정분류', sort: 0, active: false });
  assert.equal(update.status, 200);
  assert.equal(update.data.id, id);
  assert.equal(update.data.name, '가상수정분류');
  assert.equal(update.data.sort, 0);
  assert.ok(!(await manager.get(url('facility.equipment'))).data.rows.some((r) => r.id === id));
  assert.ok((await manager.get(url('facility.equipment') + '?includeArchived=1')).data.rows.some((r) => r.id === id));
  assert.throws(() => store.resolve('facility.equipment', { id }), { status: 400 });
  assert.equal(store.resolve('facility.equipment', { id }, { currentId: id }), id);
  const unknown = '이전 설치의 미등록 분류';
  assert.equal(store.describe('facility.equipment', unknown).known, false);
  assert.equal(store.resolve('facility.equipment', { id: unknown }, { currentId: unknown }), unknown);
  assert.equal(store.resolve('facility.equipment', { id: unknown }, { mode: 'filter' }), unknown);
  assert.throws(() => store.resolve('facility.equipment', { id: unknown }), { status: 400 });
  const before = store.captureInitialDefaults();
  store.bootstrap();
  assert.deepEqual(store.captureInitialDefaults(), before, '재시작 bootstrap은 편집/보관을 되돌리지 않음');
});

test('역할 검사가 입력·조회보다 먼저이고 비활성 scope는 404다', async () => {
  assert.equal((await staff.post(url('없는scope'), { name: '' })).status, 403);
  assert.equal((await staff.patch(url('facility.equipment', '없는id'), { semanticKey: '멸균기' })).status, 403);
  assert.equal((await staff.get(url('facility.equipment'))).status, 200);
  assert.equal((await staff.get(url('expenses.category'))).status, 403);
  assert.equal((await manager.post(url('facility.equipment'), { name: 'x', semanticKey: '멸균기' })).status, 400);
  assert.equal((await manager.post(url('facility.equipment'), { name: '멸균기' })).status, 409);
  assert.equal((await manager.post(url('facility.equipment'), { name: 'x', sort: 0.5 })).status, 400);
  const settings = require('../server/core/settings');
  const old = settings.getSetting('profile');
  try {
    settings.setSetting('profile', { ...old, features: { ...old.features, facility: false } });
    assert.equal((await manager.get(url('facility.equipment'))).status, 404);
    assert.equal((await manager.post(url('facility.compliance'), { name: '새 분류' })).status, 404);
  } finally { settings.setSetting('profile', old); }
});

test('지출 공통 편집은 숫자 ID·색·키워드·건수를 보존한다', async () => {
  const c = await manager.post('/api/expenses/categories', { name: '가상공통지출', color: '#123456', keywords: '가상공통키워드' });
  assert.equal(c.status, 201);
  const u = await manager.patch(url('expenses.category', c.data.id), { name: '가상공통지출수정', sort: 9 });
  assert.equal(u.status, 200);
  assert.equal(typeof u.data.id, 'number');
  const rows = (await manager.get('/api/expenses/categories')).data;
  const actual = rows.find((r) => r.id === c.data.id);
  assert.equal(actual.color, '#123456');
  assert.equal(actual.keywords, '가상공통키워드');
  assert.equal(actual.count, 0);
  assert.equal((await manager.del(`/api/expenses/categories/${c.data.id}`)).status, 200);
});

test('초기 기본값 helper는 관리자 생성 이후·snapshot 불일치를 거부하고 무쓰기다', () => {
  const before = store.captureInitialDefaults();
  assert.throws(() => store.prepareInitialDefaults({
    profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} }, snapshot: before,
  }), { status: 400 });
  assert.deepEqual(store.captureInitialDefaults(), before);
  assert.ok(db.get('SELECT COUNT(*) AS n FROM users').n > 0);
});
