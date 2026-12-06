/*
 * 이 파일이 하는 일: P3의 역할별 직접 API·AI 경계와 허용 운영 원문 보존을 검증합니다.
 * 모든 이름·차트번호·업무 내용은 시험용 가짜 자료이며 실제 공급자는 호출하지 않습니다.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, makeUser, Client } = require('./helpers');
const auth = require('../server/core/auth');
const db = require('../server/core/db');
const ai = require('../server/ai/service');

let s, staff, peer, manager, staffId;
before(async () => {
  s = await startServer({ demo: true });
  ({ client: staff, id: staffId } = await makeUser(s.admin, { name: '가짜권한직원', role: 'staff', username: 'p3staff' }));
  ({ client: peer } = await makeUser(s.admin, { name: '가짜공동직원', role: 'staff', username: 'p3peer' }));
  ({ client: manager } = await makeUser(s.admin, { name: '가짜권한실장', role: 'manager', username: 'p3manager', jobTitle: '실장' }));
});
after(async () => s && s.close());

test('공통 기능 권한: 세 역할, 기본 직원, 미로그인, 위조 level과 잘못된 최소 역할', () => {
  for (const [role, level] of Object.entries(auth.ROLE_LEVEL)) {
    auth.assertFeatureAccess({}, { role });
    for (const [minRole, need] of Object.entries(auth.ROLE_LEVEL)) {
      if (level >= need) assert.doesNotThrow(() => auth.assertFeatureAccess({ minRole }, { role }));
      else assert.throws(() => auth.assertFeatureAccess({ minRole }, { role, level: 99 }), { status: 403 });
    }
  }
  assert.throws(() => auth.assertFeatureAccess({}, null), { status: 401 });
  assert.throws(() => auth.assertFeatureAccess({}, { role: 'unknown', level: 99 }), { status: 403 });
  assert.throws(() => auth.assertFeatureAccess({ minRole: 'unknown' }, { role: 'admin' }), { status: 403 });
});

test('관리 AI 네 종류: 입력 검사보다 앞선 직원 거부, 실장·원장 데모 성공, 서비스 직접 호출도 거부', async () => {
  const po = (await manager.get('/api/inventory/orders')).data.rows[0];
  assert.ok(po);
  const cases = [
    ['expenses.categorize', { items: ['가짜 장갑 구입'] }],
    ['inventory.vendorMessage', { poId: po.id }],
    ['hr.onboarding', { jobTitle: '데스크' }],
    ['checklists.suggest', { description: '공용 마감 점검' }],
  ];
  for (const [feature, input] of cases) {
    assert.equal(ai.getFeature(feature).minRole, 'manager', feature);
    const count = db.get('SELECT COUNT(*) AS n FROM ai_usage').n;
    for (const body of [null, input]) {
      const r = await staff.post('/api/ai/run', { feature, input: body, minRole: 'staff', user: { role: 'admin' } });
      assert.equal(r.status, 403, feature);
    }
    await assert.rejects(ai.runFeature(feature, null, { user: { id: staffId, role: 'staff', level: 99 } }), { status: 403 });
    assert.equal(db.get('SELECT COUNT(*) AS n FROM ai_usage').n, count, '거부는 사용량도 만들지 않는다');
    for (const c of [manager, s.admin]) {
      const r = await c.post('/api/ai/run', { feature, input });
      assert.equal(r.status, 200, feature + JSON.stringify(r.data));
      assert.equal(r.data.demo, true);
    }
  }
  const common = await staff.post('/api/ai/run', { feature: 'board.polish', input: { kind: 'handover', text: '가짜 공용 인수인계 메모를 정리합니다.' } });
  assert.equal(common.status, 200, JSON.stringify(common.data));
  assert.equal((await new Client(s.base).post('/api/ai/run', { feature: 'expenses.categorize', input: {} })).status, 401);
});

test('직원의 관리 직접 API·CSV·검색 우회 차단과 기존 상위 역할 유지', async () => {
  const managerReads = ['/api/expenses/items', '/api/expenses/summary', '/api/expenses/export.csv', '/api/inventory/orders', '/api/admin/usage'];
  const adminReads = ['/api/admin/users', '/api/admin/security', '/api/admin/ai', '/api/admin/backups', '/api/admin/audit', '/api/admin/audit.csv', '/api/admin/system'];
  for (const url of managerReads) {
    assert.equal((await staff.get(url)).status, 403, url);
    for (const c of [manager, s.admin]) assert.equal((await c.get(url)).status, 200, url);
  }
  for (const url of adminReads) {
    for (const c of [staff, manager]) assert.equal((await c.get(url)).status, 403, url);
    assert.equal((await s.admin.get(url)).status, 200, url);
  }
  for (const c of [staff, manager]) {
    for (const [method, url] of [
      ['put', '/api/admin/ai/key'], ['put', '/api/admin/ai'], ['put', '/api/admin/clinic'],
      ['put', '/api/admin/security'], ['put', '/api/admin/profile'], ['post', '/api/admin/backups'],
      ['post', '/api/admin/backups/upload'], ['post', '/api/admin/backups/missing/restore'],
      ['get', '/api/admin/backups/missing/download'], ['del', '/api/admin/ai/key/openai'],
    ]) assert.equal((await c[method](url)).status, 403, method + url);
  }
  for (const url of ['/api/admin/people', '/api/admin/clinic', '/api/admin/profile']) {
    assert.equal((await staff.get(url)).status, 200, url);
  }
  const marker = 'P3ONLYMANAGEMENT73451';
  // 실제 관리 자료 표에만 있는 문장은 공용 검색·근거에 들어오지 않아야 한다.
  db.run("UPDATE expenses SET description = ?", marker);
  require('../server/core/settings').patchSetting('clinic', { extra: marker });
  const search = await staff.get('/api/assistant/search?q=' + marker);
  assert.equal(search.status, 200);
  assert.deepEqual(search.data.results, []);
  const ask = await staff.post('/api/ai/run', { feature: 'assistant.ask', input: { question: marker } });
  assert.equal(ask.status, 200);
  assert.deepEqual(ask.data.sources, []);
  assert.ok(!ask.data.text.includes(marker));
  const dash = await staff.get('/api/dashboard');
  assert.equal(dash.status, 200);
  assert.ok(!dash.data.stats.some((x) => x.key.startsWith('expenses')));
});

test('서식 쓰기는 실장 이상, 과거 올린 직원도 거부, 직원 읽기는 유지', async () => {
  const payload = { name: '가짜 빈 서식.txt', data: Buffer.from('빈 양식입니다.').toString('base64'), category: '서식' };
  assert.equal((await staff.post('/api/documents/files', payload)).status, 403);
  assert.equal((await staff.post('/api/documents/files', { data: 'invalid' })).status, 403);
  for (const c of [manager, s.admin]) {
    const up = await c.post('/api/documents/files', payload);
    assert.equal(up.status, 201);
    assert.equal(up.data.canEdit, true);
    const id = up.data.id;
    // 이전 버전에서 직원이 올린 파일도 현재 역할로 검사한다.
    db.run('UPDATE files SET uploaded_by = ? WHERE id = ?', staffId, id);
    const list = await staff.get('/api/documents/files?q=' + encodeURIComponent(payload.name));
    assert.equal(list.status, 200);
    assert.equal(list.data.rows.find((f) => f.id === id).canEdit, false);
    assert.equal((await staff.get(`/api/documents/files/${id}/preview`)).data.text, '빈 양식입니다.');
    assert.equal(String((await staff.get(`/api/documents/files/${id}/download`)).data), '빈 양식입니다.');
    assert.equal((await staff.patch(`/api/documents/files/${id}`, { description: '직원 변경' })).status, 403);
    assert.equal((await staff.del(`/api/documents/files/${id}`)).status, 403);
    assert.equal((await c.patch(`/api/documents/files/${id}`, { description: '확인' })).status, 200);
    assert.equal((await c.del(`/api/documents/files/${id}`)).status, 200);
  }
  assert.equal((await staff.patch('/api/documents/files/not-an-id', {})).status, 403);
  assert.equal((await staff.del('/api/documents/files/999999')).status, 403);
});

test('일반 문서·등록 지식·서식 감사에도 제출한 제목·파일명을 중복 저장하지 않는다', async () => {
  const marker = 'P3감사중복금지73451';
  const doc = await manager.post('/api/documents/docs', { kind: '기타', title: marker, content: marker });
  assert.equal(doc.status, 201);
  assert.equal((await manager.patch(`/api/documents/docs/${doc.data.id}`, { title: marker + '수정' })).status, 200);
  const copy = await manager.post(`/api/documents/docs/${doc.data.id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.equal((await manager.del(`/api/documents/docs/${doc.data.id}`)).status, 200);
  assert.equal((await manager.del(`/api/documents/docs/${copy.data.id}`)).status, 200);
  const kb = await manager.post('/api/assistant/docs', { title: marker, text: marker.repeat(3) });
  assert.equal(kb.status, 201);
  assert.equal((await manager.patch(`/api/assistant/docs/${kb.data.id}`, { title: marker + '수정' })).status, 200);
  assert.equal((await manager.del(`/api/assistant/docs/${kb.data.id}`)).status, 200);
  const file = await manager.post('/api/documents/files', { name: marker + '.txt', data: Buffer.from('빈 서식').toString('base64') });
  assert.equal(file.status, 201);
  assert.equal((await manager.patch(`/api/documents/files/${file.data.id}`, { name: marker + '수정.txt' })).status, 200);
  assert.equal((await manager.del(`/api/documents/files/${file.data.id}`)).status, 200);
  for (const [entity, id] of [['documents', doc.data.id], ['documents', copy.data.id], ['kb_docs', kb.data.id], ['files', file.data.id]]) {
    const logs = db.all('SELECT action, summary FROM audit_logs WHERE entity = ? AND entity_id = ?', entity, String(id));
    assert.ok(logs.length >= 2);
    assert.ok(logs.some((l) => l.action === 'create'));
    assert.ok(logs.some((l) => l.action === 'delete'));
    assert.ok(logs.every((l) => !l.summary.includes(marker)));
  }
});

test('운영 인수인계·회의 원문 보존, 담당자 아닌 공동 체크, 감사는 ID·행위만', async () => {
  const original = ' \n가짜 환자명: 가상하늘 / 차트번호: 000742-Aa\n운영 연락 확인\t \n';
  const revised = original + '원문 추가: 차트번호 000081\n ';
  const title = '가짜제목원문000742';
  const task = '가짜할일원문000081';
  for (const c of [staff, manager, s.admin]) {
    const post = await c.post('/api/board/posts', { kind: 'handover', title, body: original });
    assert.equal(post.status, 201);
    assert.equal((await staff.get(`/api/board/posts/${post.data.id}`)).data.body, original);
    assert.equal((await c.patch(`/api/board/posts/${post.data.id}`, { body: revised })).status, 200);
    assert.equal((await staff.get(`/api/board/posts/${post.data.id}`)).data.body, revised);
    const m = await c.post('/api/documents/minutes', {
      title, meetingDate: '2026-10-18', content: original, summary: original,
      actionItems: [{ task, owner: '가짜다른담당자', due: '' }],
    });
    assert.equal(m.status, 201);
    const id = m.data.id;
    assert.equal((await staff.get(`/api/documents/minutes/${id}`)).data.content, original);
    assert.equal((await c.patch(`/api/documents/minutes/${id}`, { content: revised })).status, 200);
    const checked = await staff.patch(`/api/documents/minutes/${id}/actions/0`, { done: true });
    assert.equal(checked.status, 200);
    assert.equal(checked.data.actionItems[0].done, true);
    assert.equal(checked.data.content, revised);
    assert.equal(checked.data.summary, original);
    assert.equal((await staff.patch(`/api/documents/minutes/${id}/actions/0`, { done: false })).status, 200);
    assert.equal((await c.del(`/api/documents/minutes/${id}`)).status, 200);
    assert.equal((await c.del(`/api/board/posts/${post.data.id}`)).status, 200);
    for (const [entity, entityId] of [['posts', post.data.id], ['documents', id]]) {
      const logs = db.all('SELECT action, entity_id, summary FROM audit_logs WHERE entity = ? AND entity_id = ?', entity, String(entityId));
      assert.ok(logs.length >= 3);
      assert.ok(logs.some((l) => l.action === 'create'));
      assert.ok(logs.some((l) => l.action === 'update'));
      assert.ok(logs.some((l) => l.action === 'delete'));
      for (const l of logs) {
        assert.equal(l.entity_id, String(entityId));
        for (const raw of [title, task, '가상하늘', '000742', '000081']) assert.ok(!l.summary.includes(raw), l.summary);
      }
    }
  }
  const templates = (await manager.get('/api/hr/onboarding/templates')).data.rows;
  const t = templates.find((x) => x.items.length);
  const r = await manager.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.id, startDate: '2026-10-18' });
  assert.equal(r.status, 201);
  const item = r.data.phases.flatMap(p => p.items).find(i => i.sourceItemId === t.items[0].id);
  assert.ok(item, '시작 당시 원본 항목을 가리키는 실행 사본');
  const itemId = item.id;
  // 온보딩 대상자/담당자와 다른 로그인 사용자도 공동 체크할 수 있다.
  assert.equal((await peer.put(`/api/hr/onboarding/runs/${r.data.id}/checks/${itemId}`, { done: true })).status, 200);
});
