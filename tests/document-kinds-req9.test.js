/* req-9: 실제 API에서 문서 종류 메타데이터·권한·참조·AI 검증과 백업 호환을 확인합니다. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { startServer, makeUser } = require('./helpers');
const db = require('../server/core/db');
const store = require('../server/modules/catalogs/store');
const { aiFeatures } = require('../server/modules/documents/ai');
let s, staff, manager;
const url = (id) => '/api/catalogs/documents.kind' + (id ? '/' + encodeURIComponent(id) : '');
const docUrl = '/api/documents/docs';
const write = aiFeatures.find(x => x.key === 'docs.write');
before(async () => {
  s = await startServer({ demo: true, profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } });
  staff = (await makeUser(s.admin, { name: '정수연', username: 'req9-staff', role: 'staff', jobTitle: '간호조무사' })).client;
  manager = (await makeUser(s.admin, { name: '이서진', username: 'req9-manager', role: 'manager', jobTitle: '실장' })).client;
});
after(async () => s && s.close());
async function create(name, extra = {}) {
  const result = await manager.post(url(), { name, ...extra });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

test('기존 종류는 ID와 기본 형식을 유지하고 새 종류는 기타 형식이 기본이다', async () => {
  // Given: 새 한의원의 기존 종류와 최소 입력
  const rows = (await staff.get(url())).data.rows;
  // When: 메타데이터 없이 새 종류 생성
  const added = await create('원내 운영');
  // Then: 기존 ID/형식과 새 종류의 안전한 기본값
  assert.deepEqual(rows.map(x => x.id), store.LEGACY['documents.kind']);
  for (const row of rows) assert.equal(row.writingFormat, row.id);
  assert.equal(rows.find(x => x.id === '공문').icon, 'building-2');
  assert.equal(added.semanticKey, null);
  assert.equal(added.writingFormat, '기타');
  assert.equal(added.icon, 'file-text');
});

test('종류 이름·아이콘·형식 수정은 저장 문서의 ID와 본문을 바꾸지 않는다', async () => {
  // Given: 기본 종류로 저장한 문서 원본
  const original = (await staff.post(docUrl, { kind: '공문', title: '거래처 안내', content: '매주 수요일 오후 납품' })).data;
  const snapshot = db.get('SELECT * FROM documents WHERE id=?', original.id);
  // When: 기본 종류의 표시와 작성 형식 변경
  const changed = await manager.patch(url('공문'), { name: '외부 업무', icon: 'book-open', writingFormat: '업무 매뉴얼' });
  // Then: 종류의 원래 ID와 기존 문서 원문 보존
  assert.equal(changed.status, 200);
  assert.equal(changed.data.id, '공문');
  assert.equal(changed.data.semanticKey, '공문');
  assert.equal(changed.data.writingFormat, '업무 매뉴얼');
  assert.deepEqual(db.get('SELECT * FROM documents WHERE id=?', original.id), snapshot);
  const fetched = (await staff.get(`${docUrl}/${original.id}`)).data;
  assert.equal(fetched.catalog.name, '외부 업무');
  assert.equal(fetched.catalog.icon, 'book-open');
});

test('직원은 종류 관리가 거절되고 기존 읽기·문서 작성 권한은 유지된다', async () => {
  // Given: 관리자가 만든 새 종류
  const row = await create('직원 공지', { icon: 'megaphone', writingFormat: '안내문' });
  // When: 직원이 종류 관리와 자기 문서 작성을 요청
  const results = await Promise.all([
    staff.post(url(), { name: '무단 종류' }),
    staff.patch(url(row.id), { writingFormat: '기타' }),
    staff.del(url(row.id)),
    staff.post(docUrl, { kind: row.id, title: '오픈 시간 안내', content: '월요일 운영 시간 확인' }),
  ]);
  // Then: 종류 관리만 제한
  assert.deepEqual(results.map(r => r.status), [403, 403, 403, 201]);
  assert.equal(results[3].data.kind, row.id);
});

test('메타데이터·중복·변경 불가 칸을 검증하고 실패 시 원본을 보존한다', async () => {
  // Given: 종류 원본과 잘못된 요청들
  const row = await create('검증용 종류');
  const bodies = [
    { icon: '<script>' }, { writingFormat: '직접 지시문' }, { writingFormat: null },
    { icon: ['file-text'] }, { semanticKey: '공문' }, { id: '공문' },
    { name: '' }, { name: '기타' }, { writingFormat: row.id },
  ];
  // When: 잘못된 메타데이터 수정
  const results = await Promise.all(bodies.map(body => manager.patch(url(row.id), body)));
  // Then: 전부 거절하고 저장 내용 불변, 다른 scope에는 메타데이터 불허
  assert.deepEqual(results.map(r => r.status), [400, 400, 400, 400, 400, 400, 400, 409, 400]);
  assert.deepEqual(store.describe('documents.kind', row.id), row);
  assert.equal((await manager.post('/api/catalogs/documents.file', { name: '문서 파일', icon: 'file-text' })).status, 400);
});

test('각 기본 작성 형식은 새 종류와 기본 종류에서 같은 AI 형식 키로 전달된다', async () => {
  // Given: 원래 7개 형식, 요청 검증을 통과한 고정 입력
  const row = await create('형식 선택');
  // When: 형식을 하나씩 저장해 실제 docs.write build 실행
  for (const format of store.LEGACY['documents.kind']) {
    assert.equal((await manager.patch(url(row.id), { writingFormat: format })).status, 200);
    const input = write.input.parse({ kind: row.id, purpose: '운영 점검 안내', tone: '정중', length: '보통' });
    const built = write.build(input, { clinic: {}, today: '2026-10-30', baseSystem: '' });
    // Then: 기계가 소비하는 형식 식별자가 정확함 (프롬프트 문구는 고정하지 않음)
    assert.equal(built.kindSemantic, format);
    assert.ok(write.parse(write.demo(input, { today: '2026-10-30', built })).title);
  }
});

test('새 종류로 실제 데모 AI 작성과 문서 저장이 되고 잘못된 AI 입력은 거절된다', async () => {
  // Given: 선택된 작성 형식과 아이콘
  const row = await create('신입 업무 안내', { icon: 'graduation-cap', writingFormat: '교육 자료' });
  // When: 일반 직원이 AI 실행 및 결과 저장
  const generated = await staff.post('/api/ai/run', { feature: 'docs.write', input: { kind: row.id, purpose: '원내 운영 교육', points: '마감 점검표 작성' } });
  assert.equal(generated.status, 200);
  assert.equal(generated.data.demo, true);
  const saved = await staff.post(docUrl, { kind: row.id, ...generated.data.data });
  // Then: 문서와 메타데이터 유지, 검증 우회 없음
  assert.equal(saved.status, 201);
  assert.equal(saved.data.catalog.writingFormat, '교육 자료');
  for (const input of [{ kind: '없는 종류', purpose: '운영 안내' }, { kind: row.id, purpose: '' }, { kind: row.id, purpose: '운영 안내', tone: '없는 어조' }]) {
    assert.equal((await staff.post('/api/ai/run', { feature: 'docs.write', input })).status, 400);
  }
});

test('보관·비공개 문서도 종류 삭제를 막고 문서를 옮긴 뒤에는 삭제된다', async () => {
  // Given: 새 종류와 비공개 문서, 보관 처리
  const row = await create('보관 업무');
  const saved = await staff.post(docUrl, { kind: row.id, title: '비공개 업무', content: '원내 공용 절차 확인', visibility: 'private' });
  assert.equal(saved.status, 201);
  assert.equal((await manager.patch(url(row.id), { active: false })).status, 200);
  // When: 사용 중 삭제 후 분류 이동 및 삭제
  assert.equal((await manager.del(url(row.id))).status, 409);
  const moved = await staff.patch(`${docUrl}/${saved.data.id}`, { kind: '기타' });
  const removed = await manager.del(url(row.id));
  // Then: 이동된 문서 내용 보존, 삭제된 ID 신규 선택 불가
  assert.equal(moved.status, 200);
  assert.equal(moved.data.content, '원내 공용 절차 확인');
  assert.equal(removed.status, 200);
  assert.equal((await staff.post(docUrl, { kind: row.id, title: '새 문서' })).status, 400);
});

test('보관된 종류의 AI 입력은 원본 문서가 있을 때만 유지된다', async () => {
  // Given: 현재 문서와 보관된 종류
  const row = await create('지난 업무', { writingFormat: '내부 규정' });
  const saved = await staff.post(docUrl, { kind: row.id, title: '업무 원칙', content: '공용 문서 확인' });
  assert.equal((await manager.patch(url(row.id), { active: false })).status, 200);
  // When: 신규 AI 입력과 원본 연결 AI 입력
  const input = { kind: row.id, purpose: '업무 원칙 안내' };
  const fresh = await staff.post('/api/ai/run', { feature: 'docs.write', input });
  const existing = await staff.post('/api/ai/run', { feature: 'docs.write', input: { ...input, sourceId: saved.data.id } });
  // Then: 새 선택은 거절, 기존 작성자는 원래 종류로 편집 가능
  assert.equal(fresh.status, 400);
  assert.equal(existing.status, 200);
});

test('미사용 기본 종류의 삭제 이력과 편집 메타데이터는 bootstrap·재연결·백업에 남는다', async () => {
  // Given: 사용하지 않은 기본 종류와 새 종류
  const row = await create('백업 업무', { icon: 'shield-check', writingFormat: '내부 규정' });
  const removed = await manager.del(url('채용 공고'));
  assert.equal(removed.status, 200);
  // When: bootstrap·DB 재연결과 실제 백업
  store.bootstrap();
  db.close();
  db.open(path.join(s.dataDir, 'dentalax.db'));
  store.bootstrap();
  const backup = require('../server/core/backup').createBackup();
  const copy = new DatabaseSync(path.join(s.dataDir, 'backups', backup.name), { readOnly: true });
  // Then: 삭제를 되돌리지 않고 형식·아이콘도 백업에 포함
  try {
    assert.equal(store.describe('documents.kind', '채용 공고').known, false);
    assert.deepEqual(store.describe('documents.kind', row.id), row);
    assert.equal(copy.prepare("SELECT 1 FROM catalog_deletions WHERE scope='documents.kind' AND id='채용 공고'").get()[1], 1);
    const backed = copy.prepare("SELECT * FROM catalog_entries WHERE scope='documents.kind' AND id=?").get(row.id);
    assert.equal(backed.icon, 'shield-check');
    assert.equal(backed.writing_format, '내부 규정');
    assert.doesNotThrow(() => require('../server/core/backup').validateDbFile(path.join(s.dataDir, 'backups', backup.name)));
  } finally { copy.close(); }
});

test('추가 마이그레이션은 옛 분류·문서와 ID를 바꾸지 않는다', () => {
  // Given: 002까지의 분류와 간단한 기존 문서
  const conn = new DatabaseSync(':memory:');
  const migrations = require('../server/modules/catalogs').migrations;
  try {
    for (const m of migrations.filter(x => x.id !== 'catalogs_003')) conn.exec(m.up);
    conn.exec("INSERT INTO catalog_entries VALUES('documents.kind','공문','기존 공문',0,1); CREATE TABLE documents(id INTEGER,doc_kind TEXT,content TEXT); INSERT INTO documents VALUES(12,'공문','보존할 본문');");
    const before = conn.prepare('SELECT * FROM documents').get();
    // When: nullable 메타데이터 migration 적용
    conn.exec(migrations.find(x => x.id === 'catalogs_003').up);
    // Then: 원래 행과 의미 보존, 메타데이터 null은 기존 형식으로 해석됨
    assert.deepEqual(conn.prepare('SELECT * FROM documents').get(), before);
    assert.deepEqual({ ...conn.prepare('SELECT * FROM catalog_entries').get() },
      { scope: 'documents.kind', id: '공문', name: '기존 공문', sort: 0, active: 1, icon: null, writing_format: null });
  } finally { conn.close(); }
});
