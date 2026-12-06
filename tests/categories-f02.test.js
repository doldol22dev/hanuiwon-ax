/* 이 파일이 하는 일: F02의 모든 업무 분류에서 권한·중복·삭제·항목 보존·재시작 후 저장을 확인합니다. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, Client, makeUser } = require('./helpers');
const db = require('../server/core/db');
const store = require('../server/modules/catalogs/store');
let s, manager, staff;
const url = (scope, id) => '/api/catalogs/' + scope + (id === undefined ? '' : '/' + encodeURIComponent(id));
const scopes = store.SCOPES.filter((scope) => scope !== 'documents.kind');

before(async () => {
  s = await startServer();
  s.admin = new Client(s.base);
  await s.admin.setupAdmin();
  manager = (await makeUser(s.admin, { name: '분류실장', username: 'f02manager', role: 'manager' })).client;
  staff = (await makeUser(s.admin, { name: '분류직원', username: 'f02staff', role: 'staff' })).client;
});
after(async () => s && s.close());

for (const scope of scopes) {
  test(`${scope}: 추가·이름 수정·중복 거절·삭제와 직원 접근 제한`, async () => {
    assert.equal((await staff.post(url(scope), { name: '직원 추가' })).status, 403);
    const c = await manager.post(url(scope), { name: '분류시험' });
    assert.equal(c.status, 201, JSON.stringify(c.data));
    const id = c.data.id;
    assert.equal((await manager.post(url(scope), { name: ' 분류시험 ' })).status, 409);
    const other = await manager.post(url(scope), { name: '다른분류' });
    assert.equal(other.status, 201);
    assert.equal((await manager.patch(url(scope, other.data.id), { name: '분류시험' })).status, 409);
    assert.equal((await staff.patch(url(scope, id), { name: '직원 수정' })).status, 403);
    assert.equal((await staff.del(url(scope, id))).status, 403);
    const renamed = await manager.patch(url(scope, id), { name: '수정분류' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.id, id);
    assert.equal(renamed.data.name, '수정분류');
    assert.equal((await manager.del(url(scope, id))).status, 200);
    assert.equal((await manager.del(url(scope, id))).status, 404);
    assert.ok(!(await manager.get(url(scope) + '?includeArchived=1')).data.rows.some((r) => r.id === id));
    assert.throws(() => store.resolve(scope, { id }), { status: 400 });
    assert.equal((await manager.del(url(scope, other.data.id))).status, 200);
    const events = db.all("SELECT action FROM audit_logs WHERE entity_id=? AND entity='catalog_entries' ORDER BY id", String(id));
    assert.deepEqual(events.map((r) => r.action), ['create', 'update', 'delete']);
  });
}

// 실제 항목 API를 통해 저장한 뒤, 분류 이름 변경과 삭제 거절이 원래 항목을 보존하는지 확인합니다.
const items = [
  ['comms.script', '/api/comms/scripts', { title: '전화 안내', body: '운영 시간은 담당자에게 확인해 주세요.' }, 'call_scripts'],
  ['comms.message', '/api/comms/templates', { title: '문자 안내', body: '방문 시간을 확인해 주세요.' }, 'message_templates'],
  ['inventory.item', '/api/inventory/items', { name: '시험 소모품', unit: '개' }, 'inv_items'],
  ['inventory.vendor', '/api/inventory/vendors', { name: '시험 공급업체' }, 'vendors'],
  ['documents.file', '/api/documents/files', { name: '빈양식.txt', mime: 'text/plain', data: Buffer.from('공용 빈 양식').toString('base64') }, 'files'],
  ['hr.training', '/api/hr/trainings', { name: '운영 교육', requiredFor: 'all' }, 'trainings'],
  ['facility.equipment', '/api/facility/equipment', { name: '시험 장비' }, 'equipment'],
  ['facility.compliance', '/api/facility/compliance/tasks', { name: '안전 점검', cycleMonths: 12 }, 'compliance_tasks'],
  ['assistant.document', '/api/assistant/docs', { title: '운영 안내', text: '업무가 끝나면 공용 공간의 정리 상태를 확인합니다.' }, 'kb_docs'],
  ['expenses.category', '/api/expenses/items', { date: '2026-10-29', amount: 1000, payee: '시험상사', paymentMethod: '카드' }, 'expenses'],
];
for (const [scope, endpoint, body, table] of items) {
  test(`${scope}: 사용 중 삭제를 막고 이름 변경 뒤 항목 ID·내용·분류 연결을 보존`, async () => {
    const c = await manager.post(url(scope), { name: '사용분류' });
    assert.equal(c.status, 201);
    const field = scope === 'expenses.category' ? 'categoryId' : 'category';
    const created = await manager.post(endpoint, { ...body, [field]: c.data.id });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const before = db.get(`SELECT * FROM ${table} WHERE id=?`, created.data.id);
    assert.ok(before);
    assert.equal((await manager.del(url(scope, c.data.id))).status, 409);
    assert.equal((await manager.patch(url(scope, c.data.id), { name: '사용분류수정' })).status, 200);
    assert.equal(store.describe(scope, c.data.id).name, '사용분류수정');
    assert.deepEqual(db.get(`SELECT * FROM ${table} WHERE id=?`, created.data.id), before);
    // 보관된 항목 역시 과거 기록이므로 삭제 차단 대상입니다.
    if (Object.hasOwn(before, 'active')) {
      db.run(`UPDATE ${table} SET active=0 WHERE id=?`, before.id);
      assert.equal((await manager.del(url(scope, c.data.id))).status, 409);
    }
  });
}

test('직종 참조는 직원·온보딩 템플릿·쉼표로 나눈 교육 대상까지 검사한다', async () => {
  const c = await manager.post(url('staff.jobtitle'), { name: '시험직종' });
  const id = c.data.id;
  const person = await makeUser(s.admin, { name: '직종시험', username: 'f02job', role: 'staff', jobTitle: id });
  assert.equal((await manager.del(url('staff.jobtitle', id))).status, 409);
  db.run("UPDATE users SET job_title='실장' WHERE id=?", person.id);
  db.run("INSERT INTO onboarding_templates(name,job_title,created_at,updated_at) VALUES(?,?,?,?)", '시험 온보딩', id, '2026-10-29', '2026-10-29');
  assert.equal((await manager.del(url('staff.jobtitle', id))).status, 409);
  db.run('UPDATE onboarding_templates SET job_title=NULL WHERE job_title=?', id);
  const training = db.get('SELECT id FROM trainings LIMIT 1');
  db.run("UPDATE trainings SET required_for=? WHERE id=?", `실장, ${id}`, training.id);
  assert.equal((await manager.del(url('staff.jobtitle', id))).status, 409);
  db.run("UPDATE trainings SET required_for='all' WHERE id=?", training.id);
  assert.equal((await manager.del(url('staff.jobtitle', id))).status, 200);
});

test('시드가 쓰지 않는 미사용 기본 분류 삭제는 bootstrap과 DB 재연결 후에도 되살아나지 않는다', async () => {
  assert.equal((await manager.del(url('inventory.item', '기타'))).status, 200);
  store.bootstrap();
  assert.equal(store.describe('inventory.item', '기타').known, false);
  const filename = require('node:path').join(s.dataDir, 'dentalax.db');
  db.close();
  db.open(filename);
  store.bootstrap();
  assert.equal(store.describe('inventory.item', '기타').known, false);
  assert.equal(store.list('inventory.item').find((c) => c.name === '사용분류수정').name, '사용분류수정');
  assert.equal((await manager.get(url('inventory.item'))).status, 200);
});

test('없는 분류·비활성 업무는 삭제할 수 없고 미사용 문서 종류는 삭제할 수 있다', async () => {
  assert.equal((await manager.del(url('없는업무', 'x'))).status, 404);
  assert.equal((await staff.del(url('없는업무', 'x'))).status, 403);
  assert.equal((await manager.del(url('documents.kind', '기타'))).status, 200);
  store.bootstrap();
  assert.equal(store.describe('documents.kind', '기타').known, false);
  const settings = require('../server/core/settings');
  const old = settings.getSetting('profile');
  try {
    settings.setSetting('profile', { ...old, features: { ...old.features, facility: false } });
    assert.equal((await manager.del(url('facility.equipment', '기타'))).status, 404);
  } finally { settings.setSetting('profile', old); }
});

test('기존 근무 유형은 미사용 삭제·사용 중 보관으로 근무표를 보존한다', async () => {
  const endpoint = '/api/hr/shift-types';
  assert.equal((await staff.post(endpoint, { code: '시험', name: '시험근무' })).status, 403);
  const created = await manager.post(endpoint, { code: '시험', name: '시험근무', hours: 8 });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal((await manager.patch(`${endpoint}/${id}`, { name: '수정근무' })).status, 200);
  const user = db.get("SELECT id FROM users WHERE username='f02staff'");
  assert.equal((await manager.post('/api/hr/schedule/bulk', { entries: [{ userId: user.id, date: '2026-10-29', shiftTypeId: id }] })).status, 200);
  const entry = db.get('SELECT * FROM schedule_entries WHERE user_id=? AND date=?', user.id, '2026-10-29');
  const removed = await manager.del(`${endpoint}/${id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.archived, true);
  assert.deepEqual(db.get('SELECT * FROM schedule_entries WHERE id=?', entry.id), entry);
  const unused = await manager.post(endpoint, { code: '미사용', name: '미사용 근무' });
  assert.equal(unused.status, 201);
  assert.equal((await manager.del(`${endpoint}/${unused.data.id}`)).data.archived, false);
});

test('시드 분류는 참조 이동 후에도 삭제를 거절하고 보관·초기화·재시드 후 모든 참조를 보존한다', async () => {
  // Given: 두 업종의 실제 예시 자료가 참조하는 분류와 직종 목록
  const settings = require('../server/core/settings');
  const oldProfile = settings.getSetting('profile');
  const references = [
    ...items.map(([scope, , , table]) => [scope, table, scope === 'expenses.category' ? 'category_id' : 'category']),
    ['staff.jobtitle', 'users', 'job_title'],
    ['staff.jobtitle', 'onboarding_templates', 'job_title'],
  ];
  const readReferences = () => {
    const refs = references.flatMap(([scope, table, column]) =>
      db.all(`SELECT DISTINCT ${column} AS id FROM ${table} WHERE ${column} IS NOT NULL AND ${column} != ''`)
        .map(({ id }) => [scope, id]));
    for (const { required_for } of db.all("SELECT required_for FROM trainings WHERE required_for != 'all'")) {
      for (const id of required_for.split(',').map(value => value.trim())) refs.push(['staff.jobtitle', id]);
    }
    return refs;
  };
  try {
    for (const industry of ['dental', 'hanuiwon']) {
      settings.setSetting('profile', { configVersion: 1, industry, configuration: 'a', features: {} });
      assert.equal((await s.admin.post('/api/admin/seed-demo')).status, 200);
      const seeded = readReferences();
      const fixed = new Map();
      for (const [scope, id] of seeded) {
        assert.equal(store.describe(scope, id).known, true, `${industry}: ${scope}/${id}`);
        // 지식 문서와 지출 시드는 현재 분류를 확인하므로 완전 삭제를 유지합니다.
        if (['assistant.document', 'expenses.category'].includes(scope)) continue;
        if (!fixed.has(scope)) fixed.set(scope, new Set());
        if (store.LEGACY[scope].includes(id)) fixed.get(scope).add(id);
      }
      assert.equal(fixed.size, 9);
      assert.ok(fixed.get('comms.script').has('진료시간'));
      if (industry === 'hanuiwon') assert.ok(fixed.get('comms.script').has('기타'));
      assert.ok(fixed.get('comms.message').has('기타'));
      assert.ok(fixed.get('staff.jobtitle').has('간호조무사'));
      assert.ok(fixed.get('hr.training').has(industry === 'hanuiwon' ? '기타' : '법정 의무'));

      // When: 현재 참조를 모두 옮긴 뒤 고정 ID의 삭제와 보관을 실제 API로 요청
      for (const [scope, ids] of fixed) {
        const moved = await manager.post(url(scope), { name: `이동분류-${industry}` });
        assert.equal(moved.status, 201);
        for (const [refScope, table, column] of references) {
          if (refScope === scope) db.run(`UPDATE ${table} SET ${column}=?`, moved.data.id);
        }
        if (scope === 'staff.jobtitle') db.run("UPDATE trainings SET required_for='all'");
        for (const id of ids) {
          assert.ok(!readReferences().some(([refScope, refId]) => refScope === scope && refId === id));
          assert.equal((await manager.del(url(scope, id))).status, 409, `${industry}: ${scope}/${id}`);
          assert.equal((await manager.patch(url(scope, id), { active: false })).status, 200);
          assert.equal((await manager.del(url(scope, id))).status, 409);
          assert.equal(store.describe(scope, id).active, false);
          assert.equal(store.describe(scope, id).known, true);
          assert.equal(db.get('SELECT 1 FROM catalog_deletions WHERE scope=? AND id=?', scope, id), undefined);
        }
      }

      // Then: 기본 서식 초기화와 예시 재입력 모두 고아 참조를 만들지 않음
      for (const endpoint of ['/api/admin/reset', '/api/admin/seed-demo']) {
        assert.equal((await s.admin.post(endpoint, { confirm: '초기화' })).status, 200);
        const refs = readReferences();
        assert.ok(refs.length > 0);
        for (const [scope, id] of refs) assert.equal(store.describe(scope, id).known, true, `${industry}: ${scope}/${id}`);
        for (const [scope, ids] of fixed) for (const id of ids) {
          assert.equal(store.describe(scope, id).active, false);
          assert.equal(store.describe(scope, id).known, true);
        }
        console.log('B2_REFERENCES', JSON.stringify({ industry, endpoint, known: refs.length,
          protected: [...fixed.values()].reduce((n, ids) => n + ids.size, 0), unknown: 0 }));
      }
    }
  } finally { settings.setSetting('profile', oldProfile); }
});
