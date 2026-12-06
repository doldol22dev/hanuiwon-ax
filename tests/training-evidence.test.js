/* 교육 증빙의 실제 HTTP 권한·파일·원자적 변경·격리 시드 시험. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { gunzipSync } = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { startServer, makeUser, Client } = require('./helpers');
const db = require('../server/core/db');
const { seedEvidence } = require('../server/modules/hr/evidence');
const { migrations } = require('../server/modules/hr/migrations');
const profile = { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} };
const base = '/api/hr/evidence';
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=', 'base64');
const jpg = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
const upload = (data = pdf, name = '교육수료증.pdf', mime = 'application/pdf') => ({ name, mime, data: data.toString('base64') });
let s, worker, peer, lead;
let seeded;

before(async () => {
  s = await startServer({ demo: true, profile });
  seeded = (await s.admin.get(base)).data;
  worker = await makeUser(s.admin, { name: '정수연', role: 'staff', username: 'evidence-worker', jobTitle: '간호조무사' });
  peer = await makeUser(s.admin, { name: '이하은', role: 'staff', username: 'evidence-peer', jobTitle: '간호조무사' });
  lead = await makeUser(s.admin, { name: '박지은', role: 'manager', username: 'evidence-manager', jobTitle: '실장' });
});
after(async () => s && s.close());

async function card(overrides = {}) {
  const res = await lead.client.post(base, {
    name: '직장 내 성희롱 예방교육', dueDate: '2026-12-01', instructions: '교육 수료증을 올려 주세요.',
    userIds: [worker.id], ...overrides,
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data;
}

function unpack(bytes) {
  const tar = gunzipSync(bytes);
  const entries = new Map();
  let pos = 0;
  while (tar[pos]) {
    const header = tar.subarray(pos, pos + 512);
    const name = header.subarray(0, 100).toString().split('\0')[0];
    const size = parseInt(header.subarray(124, 136).toString(), 8);
    const checksum = parseInt(header.subarray(148, 156).toString(), 8);
    assert.equal(checksum, header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0));
    assert.equal(header.subarray(257, 263).toString(), 'ustar\0');
    assert.ok(!name.startsWith('/') && !name.includes('..'));
    entries.set(name, tar.subarray(pos + 512, pos + 512 + size));
    pos += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(tar.subarray(pos, pos + 1024).equals(Buffer.alloc(1024)));
  return entries;
}

test('새 한의원 데모에는 카드와 제출·미제출 예시가 함께 있다', () => {
  // Given: 격리 병원의 실제 demo setup 응답
  // When: 새 증빙 카드 목록을 읽음
  const rows = seeded.rows;
  // Then: 명시된 대상만 있고 수료증과 미제출이 함께 존재
  assert.equal(rows.length, 3);
  assert.ok(rows.some((r) => r.targets.some((t) => t.completed && t.file?.mime === 'application/pdf')));
  assert.ok(rows.some((r) => r.targets.some((t) => !t.completed && !t.file)));
  assert.ok(rows.every((r) => r.targets.length > 0));
  assert.ok(seeded.suggestions.length >= 5);
  assert.equal(seeded.maxFileBytes, 20 * 1024 * 1024);
});

test('로그인하지 않으면 증빙 카드·파일·제출·묶음에 접근할 수 없다', async () => {
  // Given: 쿠키 없는 새 클라이언트
  const anonymous = new Client(s.base);
  // When: 모든 종류의 증빙 API를 요청
  const results = await Promise.all([
    anonymous.get(base), anonymous.get(`${base}/1`), anonymous.get(`${base}/files/1`),
    anonymous.get(`${base}/export?cardId=1`), anonymous.post(base, {}),
    anonymous.put(`${base}/1`, {}), anonymous.patch(`${base}/1/submission`, { completed: false }),
    anonymous.post(`${base}/1/file`, upload()),
  ]);
  // Then: 각각 인증 거절
  for (const result of results) assert.equal(result.status, 401);
});

test('실장과 원장은 카드 생성·수정을 할 수 있고 직원은 거절된다', async () => {
  // Given: 원장 카드와 다른 직원
  const created = await s.admin.post(base, { name: '개인정보보호 교육', userIds: [worker.id] });
  assert.equal(created.status, 201);
  // When: 역할별 카드 편집을 요청
  const results = await Promise.all([
    worker.client.post(base, { name: '카드', userIds: [worker.id] }),
    worker.client.put(`${base}/${created.data.id}`, { name: '수정' }),
    lead.client.put(`${base}/${created.data.id}`, { name: '개인정보보호 교육 수료증', dueDate: '2026-11-30', instructions: '수료증 제출' }),
  ]);
  // Then: 관리 권한만 허용
  assert.deepEqual(results.map((r) => r.status), [403, 403, 200]);
  assert.equal(results[2].data.dueDate, '2026-11-30');
  assert.equal(results[2].data.instructions, '수료증 제출');
});

test('직원은 본인 대상 카드와 자기 제출만 읽는다', async () => {
  // Given: 공동 대상 카드와 다른 직원 전용 카드
  const shared = await card({ userIds: [worker.id, peer.id] });
  const other = await card({ userIds: [peer.id] });
  // When: 직원 목록과 단건을 요청
  const list = await worker.client.get(base);
  const one = await worker.client.get(`${base}/${shared.id}`);
  const hidden = await worker.client.get(`${base}/${other.id}`);
  // Then: 공동 카드에서도 타인 제출·대상 정보는 숨김
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.staff, []);
  assert.ok(list.data.rows.every((r) => r.targets.length === 1 && r.targets[0].userId === worker.id));
  assert.ok(!list.data.rows.some((r) => r.id === other.id));
  assert.deepEqual(one.data.targets.map((t) => t.userId), [worker.id]);
  assert.equal(hidden.status, 404);
  assert.match(one.headers.get('cache-control'), /no-store/);
});

test('원장과 실장은 모든 대상 현황을 보되 비공개 직원 필드는 반환하지 않는다', async () => {
  // Given: 비공개 직원 양식과 공동 대상 카드
  const c = await card({ userIds: [worker.id, peer.id] });
  db.run('INSERT INTO hr_staff_profiles(user_id,phone,address,birth_date,updated_at) VALUES(?,?,?,?,?)',
    worker.id, '010-1234-9000', '부산시 시험길 12', '1993-04-05', '2026-10-30T00:00:00Z');
  // When: 관리자 둘이 목록을 요청
  const results = await Promise.all([s.admin.get(base), lead.client.get(base)]);
  // Then: 모든 대상은 보이고 주소·연락처·생년월일은 없음
  for (const result of results) {
    assert.equal(result.status, 200);
    assert.equal(result.data.rows.find((r) => r.id === c.id).targets.length, 2);
    assert.ok(result.data.staff.some((u) => u.id === worker.id));
    for (const person of [...result.data.staff, ...result.data.rows.flatMap((r) => r.targets)]) {
      for (const key of ['phone', 'address', 'birthDate', 'birth_date']) assert.equal(Object.hasOwn(person, key), false);
    }
  }
});

test('수료증 없이도 완료 여부를 독립 저장하고 문자열 boolean은 거절한다', async () => {
  // Given: 파일 없는 대상 카드
  const c = await card();
  // When: 완료 true 또는 잘못된 형식 요청
  const results = await Promise.all([
    worker.client.patch(`${base}/${c.id}/submission`, { completed: true }),
    worker.client.patch(`${base}/${c.id}/submission`, { completed: 'true' }),
  ]);
  // Then: 완료 true 저장, 수료증은 여전히 미제출, 잘못된 형식만 거절
  assert.deepEqual(results.map((r) => r.status), [200, 400]);
  assert.equal(results[0].data.targets[0].completed, true);
  assert.equal(results[0].data.targets[0].file, null);
  assert.equal(db.get('SELECT completed FROM training_evidence_targets WHERE card_id=?', c.id).completed, 1);
  const uploaded = await worker.client.post(`${base}/${c.id}/file`, upload());
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.data.targets[0].completed, true, '먼저 저장한 교육 완료는 파일 등록으로 해제하지 않는다');
});

test('직원은 자기 PDF를 올리고 완료 체크하며 원장·실장이 내려받는다', async () => {
  // Given: 본인에게 배정된 카드와 PDF 업로드
  const c = await card();
  const uploaded = await worker.client.post(`${base}/${c.id}/file`, upload());
  assert.equal(uploaded.status, 201);
  const f = uploaded.data.targets[0].file;
  // When: 완료 체크 후 권한 있는 세 사용자가 파일 다운로드
  const completed = await worker.client.patch(`${base}/${c.id}/submission`, { completed: true });
  const downloads = await Promise.all([worker.client.get(f.url), s.admin.get(f.url), lead.client.get(f.url)]);
  // Then: 실제 바이트 동일, 완료 체크 반영, 안전한 다운로드명
  assert.equal(completed.status, 200);
  assert.equal(completed.data.targets[0].completed, true);
  for (const result of downloads) {
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, pdf);
    assert.match(result.headers.get('content-disposition'), /^attachment; filename="certificate-\d+\.pdf"$/);
    assert.match(result.headers.get('cache-control'), /no-store/);
  }
});

test('공동 대상 직원도 타인의 수료증을 볼 수 없다', async () => {
  // Given: 같은 카드의 대상 직원 둘과 첫 직원 파일
  const c = await card({ userIds: [worker.id, peer.id] });
  const sent = await worker.client.post(`${base}/${c.id}/file`, upload());
  // When: 다른 대상 직원이 파일 주소로 직접 요청
  const result = await peer.client.get(sent.data.targets[0].file.url);
  // Then: 파일 존재도 노출하지 않음
  assert.equal(result.status, 404);
});

test('대상이 아닌 직원은 카드·업로드·완료·파일 모두 접근할 수 없다', async () => {
  // Given: 다른 직원에게만 배정된 카드
  const c = await card();
  const sent = await worker.client.post(`${base}/${c.id}/file`, upload());
  // When: 비대상 직원이 직접 주소 호출
  const results = await Promise.all([
    peer.client.get(`${base}/${c.id}`), peer.client.post(`${base}/${c.id}/file`, upload()),
    peer.client.patch(`${base}/${c.id}/submission`, { completed: false }),
    peer.client.get(sent.data.targets[0].file.url),
  ]);
  // Then: 전부 거절
  assert.deepEqual(results.map((r) => r.status), [404, 404, 404, 404]);
});

test('직원은 전달한 userId로 다른 직원의 제출을 바꿀 수 없다', async () => {
  // Given: 공동 대상 카드
  const c = await card({ userIds: [worker.id, peer.id] });
  // When: 자기 경로에 타인 userId를 넣음
  const results = await Promise.all([
    worker.client.post(`${base}/${c.id}/file`, { ...upload(), userId: peer.id }),
    worker.client.patch(`${base}/${c.id}/submission`, { completed: false, userId: peer.id }),
  ]);
  // Then: 타인 지정이 거절되며 아무 파일도 없음
  assert.deepEqual(results.map((r) => r.status), [403, 403]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM training_evidence_files WHERE card_id=?', c.id).n, 0);
});

for (const [name, mime, bytes] of [['수료증.PNG', 'image/png', png], ['수료증.jpeg', 'image/jpeg', jpg]]) {
  test(`${mime}는 확장자와 magic이 일치할 때 업로드된다`, async () => {
    // Given: 지정 형식의 카드와 파일
    const c = await card();
    // When: 형식이 맞는 파일 업로드
    const result = await worker.client.post(`${base}/${c.id}/file`, upload(bytes, name, mime));
    // Then: 유형과 원문 바이트 보존
    assert.equal(result.status, 201);
    const downloaded = await worker.client.get(result.data.targets[0].file.url);
    assert.equal(downloaded.headers.get('content-type'), mime);
    assert.deepEqual(downloaded.data, bytes);
  });
}

test('확장자·magic·MIME 불일치와 빈 파일·깨진 base64가 거절된다', async () => {
  // Given: 대상 카드와 잘못된 파일 입력들
  const c = await card();
  const bodies = [
    upload(pdf, '수료증.html', 'text/html'), upload(png, '수료증.pdf'), upload(pdf, '수료증.pdf', 'image/png'),
    upload(Buffer.from('<html>fake</html>')), { name: 'x.pdf', data: '' },
    { name: 'x.pdf', data: '!!!!' }, { name: 'x.pdf', data: 'JVBERi0=' + '\n' },
  ];
  // When: 잘못된 파일들을 업로드
  const results = await Promise.all(bodies.map((body) => worker.client.post(`${base}/${c.id}/file`, body)));
  // Then: 저장 없이 모두 거절
  assert.ok(results.every((r) => r.status === 400));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM training_evidence_files WHERE card_id=?', c.id).n, 0);
});

test('20MiB를 넘는 수료증은 413으로 거절된다', async () => {
  // Given: 제한보다 1바이트 큰 PDF
  const c = await card();
  const bytes = Buffer.alloc(20 * 1024 * 1024 + 1, 32);
  pdf.copy(bytes);
  // When: 큰 파일 업로드
  const result = await worker.client.post(`${base}/${c.id}/file`, upload(bytes));
  // Then: 서버에서도 제한
  assert.equal(result.status, 413);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM training_evidence_files WHERE card_id=?', c.id).n, 0);
});

test('파일 교체는 이전 URL을 폐기하되 교육 완료 체크는 보존한다', async () => {
  // Given: 완료된 PDF 제출
  const c = await card();
  const first = await worker.client.post(`${base}/${c.id}/file`, upload());
  await worker.client.patch(`${base}/${c.id}/submission`, { completed: true });
  // When: PNG로 교체
  const result = await worker.client.post(`${base}/${c.id}/file`, upload(png, '../../수료증.png', 'image/png'));
  // Then: 하나만 보관하고 이전 파일 URL은 사라짐
  assert.equal(result.status, 201);
  const target = result.data.targets[0];
  assert.equal(target.completed, true);
  assert.equal(target.file.name, '수료증.png');
  assert.notEqual(target.file.id, first.data.targets[0].file.id);
  assert.equal((await worker.client.get(first.data.targets[0].file.url)).status, 404);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM training_evidence_files WHERE card_id=?', c.id).n, 1);
});

test('파일 교체 중 DB 실패가 발생하면 기존 파일과 완료 상태가 보존된다', async () => {
  // Given: 정상 파일과 완료 상태, 새 INSERT만 막는 격리 DB 트리거
  const c = await card();
  const first = await worker.client.post(`${base}/${c.id}/file`, upload());
  await worker.client.patch(`${base}/${c.id}/submission`, { completed: true });
  db.exec(`CREATE TRIGGER evidence_replace_failure BEFORE INSERT ON training_evidence_files
    WHEN NEW.card_id=${c.id} BEGIN SELECT RAISE(ABORT,'forced evidence insert failure'); END;`);
  // When: 교체 시도 중 DB 저장 오류
  let result;
  try {
    result = await worker.client.post(`${base}/${c.id}/file`, upload(png, '수료증.png', 'image/png'));
  } finally {
    db.exec('DROP TRIGGER evidence_replace_failure');
  }
  // Then: 이전 파일 삭제와 체크 변경까지 롤백
  assert.equal(result.status, 500);
  const state = (await worker.client.get(`${base}/${c.id}`)).data.targets[0];
  assert.equal(state.file.id, first.data.targets[0].file.id);
  assert.equal(state.completed, true);
  assert.deepEqual((await worker.client.get(state.file.url)).data, pdf);
});

for (const [name, mime, bytes] of [['수료증.pdf', 'application/pdf', pdf], ['수료증.png', 'image/png', png], ['수료증.jpg', 'image/jpeg', jpg]]) {
test(`${mime}: 대상에서 제외해도 제출·파일은 보관되고 다시 추가하면 그대로 이어진다`, async () => {
  // Given: 두 대상에게 각각 파일이 있는 카드
  const c = await card({ userIds: [worker.id, peer.id] });
  const first = await worker.client.post(`${base}/${c.id}/file`, upload(bytes, name, mime));
  const second = await peer.client.post(`${base}/${c.id}/file`, upload());
  await worker.client.patch(`${base}/${c.id}/submission`, { completed: true });
  const prior = (await worker.client.get(`${base}/${c.id}`)).data.targets[0];
  await peer.client.patch(`${base}/${c.id}/submission`, { completed: true });
  // When: 첫 대상만 제거
  const result = await lead.client.put(`${base}/${c.id}`, { userIds: [peer.id] });
  // Then: 관리자는 보관된 기록·파일을 읽고 직원은 제외된 카드에 접근하지 못한다.
  assert.equal(result.status, 200);
  const archived = result.data.targets.find((t) => t.userId === worker.id);
  assert.ok(archived, '제외된 직원의 제출 기록이 남아야 한다');
  assert.equal(archived.active, false);
  assert.equal(archived.completed, true);
  assert.equal(archived.submittedAt, prior.submittedAt);
  assert.equal(archived.file.id, first.data.targets[0].file.id);
  assert.equal(result.data.targets.find((t) => t.userId === peer.id).file.id, second.data.targets[0].file.id);
  assert.equal((await worker.client.get(`${base}/${c.id}`)).status, 404);
  assert.ok(!(await worker.client.get(base)).data.rows.some((r) => r.id === c.id));
  assert.equal((await worker.client.get(archived.file.url)).status, 404);
  assert.equal((await worker.client.patch(`${base}/${c.id}/submission`, { completed: false })).status, 404);
  assert.equal((await worker.client.post(`${base}/${c.id}/file`, upload())).status, 404);
  for (const client of [s.admin, lead.client]) {
    assert.deepEqual((await client.get(archived.file.url)).data, bytes);
    const bundle = unpack((await client.get(`${base}/export?cardId=${c.id}&userId=${worker.id}`)).data);
    assert.deepEqual(bundle.get(`card-${c.id}/user-${worker.id}.${name.split('.').pop()}`), bytes);
    assert.ok(bundle.get('status.csv').toString().includes('대상에서 제외됨(보관)'));
  }
  const restored = await lead.client.put(`${base}/${c.id}`, { userIds: [worker.id, peer.id] });
  assert.equal(restored.status, 200);
  assert.deepEqual((await worker.client.get(`${base}/${c.id}`)).data.targets[0], prior);
  assert.deepEqual((await worker.client.get(archived.file.url)).data, bytes);
});
}

test('대상 변경 실패는 카드 수정과 제출 삭제를 함께 되돌린다', async () => {
  // Given: 파일이 있는 카드와 타인 대상 INSERT를 막는 트리거
  const c = await card();
  const sent = await worker.client.post(`${base}/${c.id}/file`, upload());
  db.exec(`CREATE TRIGGER evidence_target_failure BEFORE INSERT ON training_evidence_targets
    WHEN NEW.card_id=${c.id} AND NEW.user_id=${peer.id}
    BEGIN SELECT RAISE(ABORT,'forced evidence target failure'); END;`);
  // When: 이름과 대상 교체를 함께 시도
  let result;
  try {
    result = await lead.client.put(`${base}/${c.id}`, { name: '바꾼 교육', userIds: [peer.id] });
  } finally {
    db.exec('DROP TRIGGER evidence_target_failure');
  }
  // Then: 이름·대상·파일 모두 이전 상태
  assert.equal(result.status, 500);
  const state = (await s.admin.get(`${base}/${c.id}`)).data;
  assert.equal(state.name, c.name);
  assert.deepEqual(state.targets.map((t) => t.userId), [worker.id]);
  assert.equal(state.targets[0].file.id, sent.data.targets[0].file.id);
});

test('중복·없는 대상과 잘못된 기한은 원래 카드에 영향을 주지 않는다', async () => {
  // Given: 기존 카드와 잘못된 부분 수정
  const c = await card();
  // When: 대상·기한 검증을 실패시키는 수정
  const results = await Promise.all([
    lead.client.put(`${base}/${c.id}`, { userIds: [worker.id, worker.id] }),
    lead.client.put(`${base}/${c.id}`, { userIds: [9999999] }),
    lead.client.put(`${base}/${c.id}`, { userIds: [] }),
    lead.client.put(`${base}/${c.id}`, { dueDate: '2026-02-30' }),
  ]);
  // Then: 원래 카드 보존
  assert.deepEqual(results.map((r) => r.status), [400, 400, 400, 400]);
  assert.deepEqual((await lead.client.get(`${base}/${c.id}`)).data, c);
});

test('교육별·직원별 묶음은 상태 CSV와 실제 파일만 담고 직원은 내려받지 못한다', async () => {
  // Given: 다른 직원별 카드와 파일
  const a = await card({ userIds: [worker.id] });
  const b = await card({ userIds: [peer.id] });
  await worker.client.post(`${base}/${a.id}/file`, upload());
  await peer.client.post(`${base}/${b.id}/file`, upload(png, '수료증.png', 'image/png'));
  // When: 교육별·직원별 내보내기 및 직원의 무단 요청
  const byCard = await s.admin.get(`${base}/export?cardId=${a.id}`);
  const byUser = await lead.client.get(`${base}/export?cardId=${b.id}&userId=${peer.id}`);
  const byEmployee = await lead.client.get(`${base}/export?userId=${peer.id}`);
  const denied = await worker.client.get(`${base}/export?cardId=${a.id}`);
  // Then: 표준 tar header·checksum, 필터·내용·파일 경로 확인
  assert.equal(byCard.status, 200);
  assert.equal(byUser.status, 200);
  assert.equal(byEmployee.status, 200);
  assert.equal(denied.status, 403);
  const cardEntries = unpack(byCard.data);
  assert.deepEqual([...cardEntries.keys()], ['status.csv', `card-${a.id}/user-${worker.id}.pdf`]);
  assert.deepEqual(cardEntries.get(`card-${a.id}/user-${worker.id}.pdf`), pdf);
  assert.ok(cardEntries.get('status.csv').toString().includes(`card-${a.id}/user-${worker.id}.pdf`));
  const userEntries = unpack(byUser.data);
  assert.deepEqual([...userEntries.keys()], ['status.csv', `card-${b.id}/user-${peer.id}.png`]);
  assert.deepEqual(userEntries.get(`card-${b.id}/user-${peer.id}.png`), png);
  assert.ok([...unpack(byEmployee.data).keys()].slice(1).every((name) => name.includes(`/user-${peer.id}.`)));
});

test('내보내기는 필터가 필요하고 과도한 묶음은 저장 내용 읽기 전에 거절한다', async () => {
  // Given: 100MiB가 넘는 것으로 보고되는 격리 파일 메타데이터
  const c = await card({ userIds: [worker.id, peer.id] });
  await worker.client.post(`${base}/${c.id}/file`, upload());
  await peer.client.post(`${base}/${c.id}/file`, upload());
  // 실제 바이트를 할당하지 않고 묶음 메타데이터 경계를 시험합니다.
  db.exec('PRAGMA ignore_check_constraints=ON');
  db.run('UPDATE training_evidence_files SET size=? WHERE card_id=?', 60 * 1024 * 1024, c.id);
  // When: 잘못된 필터와 과대 묶음 다운로드
  let results;
  try {
    results = await Promise.all([
      lead.client.get(`${base}/export`), lead.client.get(`${base}/export?cardId=wrong`),
      lead.client.get(`${base}/export?cardId=${c.id}`),
    ]);
  } finally {
    db.run('UPDATE training_evidence_files SET size=? WHERE card_id=?', pdf.length, c.id);
    db.exec('PRAGMA ignore_check_constraints=OFF');
  }
  // Then: 필터 오류 400, 크기 초과 413
  assert.deepEqual(results.map((r) => r.status), [400, 400, 413]);
});

test('수료증은 공용 서식·검색에 들어가지 않고 감사에는 파일명이 남지 않는다', async () => {
  // Given: 고유 파일명을 가진 수료증
  const c = await card();
  const marker = 'PRIVATE_CERTIFICATE_9981';
  const priorFiles = db.get('SELECT COUNT(*) AS n FROM files').n;
  const priorRecords = db.get('SELECT COUNT(*) AS n FROM training_records').n;
  // When: 비공개 파일을 올림
  const result = await worker.client.post(`${base}/${c.id}/file`, upload(pdf, `${marker}.pdf`));
  // Then: 전용 BLOB만 변경, 공용 서식과 기존 이수 기록 불변, 감사에 파일명 없음
  assert.equal(result.status, 201);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM files').n, priorFiles);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM training_records').n, priorRecords);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM kb_docs WHERE filename LIKE ?', `%${marker}%`).n, 0);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM audit_logs WHERE entity LIKE 'training_evidence%' AND summary LIKE ?", `%${marker}%`).n, 0);
});

test('추가 migration은 이전 교육 기록을 건드리지 않고 전용 표만 만든다', () => {
  // Given: 기존 자료 한 행이 있는 독립 메모리 DB
  const conn = new DatabaseSync(':memory:');
  try {
    conn.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1); CREATE TABLE training_records(id INTEGER, memo TEXT); INSERT INTO training_records VALUES(7,'preserve');");
    const migration = migrations.find((m) => m.id === 'hr_003_evidence');
    // When: 새 migration만 적용
    conn.exec(migration.up);
    // Then: 업무 자료 그대로, 빈 새 표와 정상 외래 키
    assert.deepEqual({ ...conn.prepare('SELECT * FROM training_records').get() }, { id: 7, memo: 'preserve' });
    assert.equal(conn.prepare('SELECT COUNT(*) AS n FROM training_evidence_cards').get().n, 0);
    assert.deepEqual(conn.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    conn.close();
  }
});

test('보관 migration은 기존 완료·제출·파일을 보존하고 기존 대상을 활성으로 둔다', () => {
  // Given: 보관 열이 없던 기존 증빙 DB와 제출 파일
  const conn = new DatabaseSync(':memory:');
  try {
    conn.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1);');
    conn.exec(migrations.find((m) => m.id === 'hr_003_evidence').up);
    conn.exec(`INSERT INTO training_evidence_cards VALUES(1,'교육',NULL,'',1,'created','updated');
      INSERT INTO training_evidence_targets VALUES(1,1,1,'submitted');
      INSERT INTO training_evidence_files VALUES(1,1,1,'수료증.pdf','application/pdf',5,X'255044462D','uploaded');`);
    // When: 배포된 기존 DB에 새 migration 적용
    conn.exec(migrations.find((m) => m.id === 'hr_004_evidence_retention').up);
    // Then: 원본 자료와 외래 키 유지
    assert.deepEqual({ ...conn.prepare('SELECT * FROM training_evidence_targets').get() },
      { card_id: 1, user_id: 1, completed: 1, submitted_at: 'submitted', active: 1 });
    assert.deepEqual(Buffer.from(conn.prepare('SELECT data FROM training_evidence_files').get().data), Buffer.from('%PDF-'));
    assert.deepEqual(conn.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    conn.close();
  }
});

test('재사용 seed helper는 기존 카드를 덮어쓰지 않고 초기화는 전용 표를 자식부터 지운다', () => {
  // Given: 운영과 분리된 현재 시험 DB의 카드·파일 snapshot
  const snapshot = db.all('SELECT * FROM training_evidence_cards ORDER BY id');
  const { resetTables } = require('../server/modules/hr');
  // When: 명시 demo helper를 다시 호출
  const result = seedEvidence({ users: { admin: 1, manager: lead.id }, today: '2026-10-30', profile });
  // Then: 중복·덮어쓰기 없고 reset 계약은 올바른 순서
  assert.deepEqual(result, { seeded: false, cardIds: [] });
  assert.deepEqual(db.all('SELECT * FROM training_evidence_cards ORDER BY id'), snapshot);
  assert.ok(resetTables.indexOf('training_evidence_files') < resetTables.indexOf('training_evidence_targets'));
  assert.ok(resetTables.indexOf('training_evidence_targets') < resetTables.indexOf('training_evidence_cards'));
  assert.ok(resetTables.includes('hr_staff_profiles'));
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
});
