/* 이 파일이 하는 일: 직원관리 권한·개인정보 분리·연락망·예시 자료를 격리 시험합니다. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, makeUser, Client } = require('./helpers');
const db = require('../server/core/db');
const { migrations, resetTables, seedProfiles } = require('../server/modules/hr/staff');

let server;
let staff;
let staffId;
let manager;
let inactiveId;
before(async () => {
  server = await startServer({ demo: true });
  ({ client: staff, id: staffId } = await makeUser(server.admin, { name: '김직원', role: 'staff', username: 'private-staff' }));
  ({ client: manager } = await makeUser(server.admin, { name: '이실장', role: 'manager', username: 'private-manager', jobTitle: '실장' }));
  const inactive = await server.admin.post('/api/admin/users', { name: '퇴사직원', role: 'staff', jobTitle: '간호조무사' });
  assert.equal(inactive.status, 201);
  inactiveId = inactive.data.id;
  assert.equal((await server.admin.patch(`/api/admin/users/${inactiveId}`, { status: 'inactive' })).status, 200);
});
after(async () => server && server.close());

test('admin만 직원 양식·연락망을 읽고 고칠 수 있다 (실장과 본인도 거절)', async () => {
  const guest = new Client(server.base);
  for (const [client, status] of [[guest, 401], [staff, 403], [manager, 403]]) {
    assert.equal((await client.get('/api/hr/staff')).status, status);
    assert.equal((await client.get('/api/hr/staff/contacts')).status, status);
    assert.equal((await client.patch(`/api/hr/staff/${staffId}`, { phone: '010-1111-2222' })).status, status);
  }
  const list = await server.admin.get('/api/hr/staff');
  assert.equal(list.status, 200);
  assert.ok(list.data.rows.some((row) => row.id === staffId && row.phone === null));
  assert.ok(list.data.rows.some((row) => row.id === inactiveId && row.status === 'inactive'), '기존 비활성 계정도 선택 가능');
});

test('여섯 칸 저장은 기존 계정과 연결되며 부분 수정·빈 값 삭제를 지원한다', async () => {
  const values = {
    name: '김하늘',
    jobTitle: '간호조무사',
    hireDate: '2024-03-04',
    phone: '010-2345-6789',
    address: '서울시 중구 예시로 12',
    birthDate: '1994-02-28',
  };
  const saved = await server.admin.patch(`/api/hr/staff/${staffId}`, values);
  assert.equal(saved.status, 200);
  for (const [key, value] of Object.entries(values)) assert.equal(saved.data[key], value);
  const account = (await server.admin.get('/api/admin/users')).data.users.find((row) => row.id === staffId);
  assert.deepEqual([account.name, account.jobTitle, account.hireDate], [values.name, values.jobTitle, values.hireDate]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM hr_staff_profiles WHERE user_id=?', staffId).n, 1);
  const partial = await server.admin.patch(`/api/hr/staff/${staffId}`, { phone: '010-9999-0000' });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.address, values.address);
  assert.equal(partial.data.name, values.name);
  const cleared = await server.admin.patch(`/api/hr/staff/${staffId}`, { phone: null, address: '', birthDate: null, hireDate: null });
  assert.equal(cleared.status, 200);
  for (const key of ['phone', 'address', 'birthDate', 'hireDate']) assert.equal(cleared.data[key], null);
  assert.equal(cleared.data.name, values.name);
});

test('연락망은 재직자의 이름·직종 표시명·개인 번호만 반환한다', async () => {
  assert.equal((await server.admin.patch(`/api/hr/staff/${staffId}`, {
    phone: '010-2222-3333', address: '연락망에 표시하면 안 되는 주소', birthDate: '1993-01-02',
  })).status, 200);
  await server.admin.patch(`/api/hr/staff/${inactiveId}`, { phone: '010-0000-0000' });
  const response = await server.admin.get('/api/hr/staff/contacts');
  assert.equal(response.status, 200);
  for (const row of response.data.rows) assert.deepEqual(Object.keys(row).sort(), ['jobTitle', 'name', 'phone']);
  assert.deepEqual(response.data.rows.find((row) => row.name === '김하늘'), {
    name: '김하늘', jobTitle: '간호조무사', phone: '010-2222-3333',
  });
  assert.equal(response.data.rows.some((row) => row.name === '퇴사직원'), false);
});

test('잘못된 날짜·직종·추가 필드는 거절하고 기존 값은 보존한다', async () => {
  const beforeRow = (await server.admin.get('/api/hr/staff')).data.rows.find((row) => row.id === staffId);
  const invalid = [
    { name: '' }, { name: 'x'.repeat(31) }, { birthDate: '2026-02-30' }, { hireDate: '2026-13-01' },
    { jobTitle: '없는직종' }, { jobTitle: null }, { phone: 'x'.repeat(31) }, { phone: '전화번호 아님' },
    { address: 'x'.repeat(301) }, { address: {} }, { birthDate: [] },
    { residentId: '금지된 추가 칸' }, { role: 'admin' }, { name: '바뀌면 안 됨', extraDocument: true }, {},
  ];
  for (const body of invalid) {
    assert.equal((await server.admin.patch(`/api/hr/staff/${staffId}`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await server.admin.patch('/api/hr/staff/999999999', { name: '없음' })).status, 404);
  assert.equal((await server.admin.patch('/api/hr/staff/not-an-id', { name: '없음' })).status, 400);
  const afterRow = (await server.admin.get('/api/hr/staff')).data.rows.find((row) => row.id === staffId);
  assert.deepEqual(afterRow, beforeRow);
});

test('공개 계정·인사 목록과 활동 기록에 새 개인정보 값이 섞이지 않는다', async () => {
  for (const url of ['/api/admin/people', '/api/hr/schedule', '/api/hr/training/matrix', '/api/auth/status']) {
    const response = await staff.get(url);
    assert.equal(response.status, 200);
    const serialized = JSON.stringify(response.data);
    for (const value of ['010-2222-3333', '연락망에 표시하면 안 되는 주소', '1993-01-02']) {
      assert.equal(serialized.includes(value), false, url);
    }
  }
  const audit = await server.admin.get('/api/admin/audit');
  assert.equal(audit.status, 200);
  for (const value of ['010-2222-3333', '연락망에 표시하면 안 되는 주소', '1993-01-02']) {
    assert.equal(JSON.stringify(audit.data).includes(value), false);
  }
});

test('마이그레이션은 재적용해도 보존되고 사용자 외래 키와 초기화 표를 제공한다', () => {
  assert.deepEqual(resetTables, ['hr_staff_profiles']);
  assert.equal(migrations[0].id, 'hr_staff_001');
  const beforeRow = db.get('SELECT * FROM hr_staff_profiles WHERE user_id=?', staffId);
  db.migrate(migrations);
  assert.deepEqual(db.get('SELECT * FROM hr_staff_profiles WHERE user_id=?', staffId), beforeRow);
  assert.throws(() => db.run('INSERT INTO hr_staff_profiles(user_id,updated_at) VALUES(?,?)', 999999999, '2026-10-30'));
  const columnNames = db.all('PRAGMA table_info(hr_staff_profiles)').map((row) => row.name);
  assert.deepEqual(columnNames, ['user_id', 'phone', 'address', 'birth_date', 'updated_at']);
});

test('한의원 예시 도우미는 기존 계정에만 추가하고 기존 양식을 보존한다', () => {
  const users = { manager: staffId, hyg1: inactiveId };
  const current = db.get('SELECT * FROM hr_staff_profiles WHERE user_id=?', staffId);
  assert.deepEqual(seedProfiles({ users, profile: { industry: 'dental' } }), { seeded: false, userIds: [] });
  assert.deepEqual(seedProfiles({ users, profile: { industry: 'hanuiwon' } }), { seeded: false, userIds: [] });
  assert.deepEqual(db.get('SELECT * FROM hr_staff_profiles WHERE user_id=?', staffId), current);
  const managerId = db.get("SELECT id FROM users WHERE username='private-manager'").id;
  const count = db.get('SELECT COUNT(*) AS n FROM users').n;
  assert.deepEqual(seedProfiles({ users: { manager: managerId }, profile: { industry: 'hanuiwon' } }),
    { seeded: true, userIds: [managerId] });
  assert.equal(db.get('SELECT phone FROM hr_staff_profiles WHERE user_id=?', managerId).phone, '010-0000-1001');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM users').n, count);
  assert.deepEqual(seedProfiles({ users: { manager: managerId }, profile: { industry: 'hanuiwon' } }),
    { seeded: false, userIds: [] });
});
