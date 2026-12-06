/*
 * 이 파일이 하는 일: 한의원 시드의 기본 서식·업무 이력 분리와 화면에서 쓰는 예시 자료 구조를 확인합니다.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startServer, Client } = require('./helpers');
const { HANUIWON_REVIEW_TEMPLATES } = require('../server/modules/comms/seed');
const { checkReply, listVars, fillVars, smsKind, smsBytes } = require('../server/modules/comms/rules');
const { VARIABLES } = require('../server/modules/comms/ai');

const profile = { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} };

test('리뷰 예시는 고유한 상황별 세 말투를 제공하고 기존 주의 표현 검사를 통과한다', () => {
  // Given: 저장하지 않는 공개 응대 예시 묶음
  const templates = HANUIWON_REVIEW_TEMPLATES;
  // When: 화면에서 사용할 모양과 공개 답글 검사 결과를 읽음
  const results = templates.flatMap(item => item.replies.map(reply => checkReply(reply.text)));
  // Then: 자연어 문장을 고정하지 않고 식별자·분기·공개 응대 규칙만 확인
  assert.ok(templates.length >= 9);
  assert.equal(new Set(templates.map(item => item.id)).size, templates.length);
  assert.ok(templates.some(item => item.rating <= 2));
  assert.ok(templates.some(item => item.rating === 3));
  assert.ok(templates.some(item => item.rating >= 4));
  for (const item of templates) {
    assert.equal(typeof item.id, 'string');
    assert.equal(typeof item.title, 'string');
    assert.equal(typeof item.review, 'string');
    assert.ok(item.review.length >= 2 && item.review.length <= 2000);
    assert.ok(Number.isInteger(item.rating) && item.rating >= 1 && item.rating <= 5);
    assert.deepEqual(item.replies.map(reply => reply.label), ['정중', '따뜻', '간결']);
    for (const reply of item.replies) assert.ok(reply.text.length > 0 && reply.text.length <= 3000);
  }
  for (const result of results) assert.deepEqual(result.warnings, []);
});

for (const demo of [false, true]) test(`한의원 ${demo ? 'demo' : 'starter'} 시드는 서식과 이력을 분리하고 재시작 때 편집을 보존한다`, async () => {
  // Given: 운영 자료와 분리한 임시 병원
  const s = await startServer();
  try {
    const client = new Client(s.base);
    // When: 실제 최초 설정 경로로 선택한 모드의 시드를 넣음
    const setup = await client.setupAdmin({ profile, demo });
    // Then: 저장된 서식 구조, 변수·분류·외래 키와 모드별 업무 이력 확인
    assert.equal(setup.status, 200);
    const db = require('../server/core/db');
    const settings = require('../server/core/settings');
    const catalogs = require('../server/modules/catalogs/store');
    const vendor = catalogs.describe('inventory.vendor', '재료상');
    assert.equal(vendor.name, '한의용품');
    assert.equal(catalogs.resolve('inventory.vendor', { name: vendor.name }), vendor.id);
    assert.throws(() => catalogs.create('inventory.vendor', { name: vendor.name }));
    catalogs.update('inventory.vendor', vendor.id, { name: '원내 지정 공급처' });
    assert.equal(catalogs.describe('inventory.vendor', vendor.id).name, '원내 지정 공급처');
    catalogs.update('inventory.vendor', vendor.id, { name: vendor.name });
    const scripts = db.all('SELECT * FROM call_scripts');
    const messages = db.all('SELECT * FROM message_templates');
    assert.ok(scripts.length >= 15);
    assert.ok(messages.length >= 15);
    for (const [scope, rows] of [['comms.script', scripts], ['comms.message', messages]]) {
      assert.equal(new Set(rows.map(row => row.title)).size, rows.length);
      for (const row of rows) {
        assert.ok(row.author_id);
        const category = catalogs.describe(scope, row.category);
        assert.equal(category.known, true);
        assert.equal(category.active, true);
        assert.ok(row.body.length > 0);
        assert.ok(Number.isFinite(Date.parse(row.created_at)));
      }
    }
    const sample = Object.fromEntries(VARIABLES.map(variable => [variable, '예시']));
    for (const row of messages) {
      assert.ok(row.body.length <= 2000);
      for (const variable of listVars(row.body)) assert.ok(VARIABLES.includes(variable), variable);
      assert.deepEqual(listVars(fillVars(row.body, sample)), []);
      assert.equal(smsKind(smsBytes(fillVars(row.body, sample))).over, false);
    }
    for (const table of ['inv_items', 'inv_moves', 'purchase_orders', 'expenses', 'documents', 'files',
      'training_records', 'schedule_entries', 'leave_requests', 'equipment', 'equipment_logs']) {
      const count = db.get(`SELECT COUNT(*) AS n FROM ${table}`).n;
      if (demo) assert.ok(count > 0, table);
      else assert.equal(count, 0, table);
    }
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sterilization_logs').n, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM users WHERE is_demo=1').n, demo ? 6 : 0);
    if (!demo) {
      assert.equal(settings.getSetting('clinic').hours, '');
      assert.equal(db.get('SELECT COUNT(*) AS n FROM compliance_tasks WHERE next_due IS NOT NULL OR owner_id IS NOT NULL').n, 0);
    } else {
      assert.equal(db.get('SELECT COUNT(*) AS n FROM inv_items').n, 27);
      assert.equal(db.get('SELECT COUNT(*) AS n FROM vendors').n, 5);
      assert.ok(db.get('SELECT COUNT(*) AS n FROM purchase_order_items WHERE received_qty > 0 AND received_qty < qty').n > 0);
      for (const template of require('../server/modules/checklists/seed').templatesFor({ profile })) {
        const suggested = await client.post('/api/ai/run', { feature: 'checklists.suggest',
          input: { description: template.name, timing: template.timing } });
        assert.equal(suggested.status, 200);
        assert.equal(suggested.data.demo, true);
        assert.ok(suggested.data.data.items.length >= 8);
        const allowed = new Set(template.items.map(([text]) => text));
        assert.ok(suggested.data.data.items.every((item) => allowed.has(item.text)));
      }
      for (const row of db.all('SELECT mime,size,data FROM files')) {
        assert.equal(row.size, row.data.length);
        assert.ok(['text/plain', 'text/csv', 'text/markdown'].includes(row.mime));
      }
    }
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    const first = messages[0];
    db.run('UPDATE message_templates SET body=? WHERE id=?', '병원에서 편집한 내용', first.id);
    require('../server/app').init(path.join(s.dataDir, 'dentalax.db'));
    assert.equal(db.get('SELECT body FROM message_templates WHERE id=?', first.id).body, '병원에서 편집한 내용');
    assert.equal(db.get('SELECT COUNT(*) AS n FROM message_templates').n, messages.length);
    console.log('SEED_CONTENT', JSON.stringify({ mode: demo ? 'demo' : 'starter', scripts: scripts.length,
      messages: messages.length, reviewScenarios: HANUIWON_REVIEW_TEMPLATES.length, foreignKeyErrors: 0 }));
  } finally { await s.close(); }
});
