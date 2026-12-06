/* 이 파일이 하는 일: 기존 병원 사본에 예시를 보태는 명령의 보존·중복 방지와 실제 조회를 확인합니다. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { startInstance, Client } = require('./helpers');

test('기존 한의원 사본의 예시 준비 명령은 기존 양식을 보존하고 재실행해도 중복하지 않는다', async () => {
  // Given: 기존 데모 명부가 있는 격리 한의원. 서버는 명령 실행 전에 정상 종료한다.
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || path.join(root, 'tmp'), 'fix2-seed-'));
  const password = crypto.randomBytes(20).toString('hex') + '!A';
  const env = { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a', DENTALAX_WORKSPACE_CHILD: 'true' };
  let instance;
  try {
    instance = await startInstance(dir, env);
    const client = new Client(instance.base);
    assert.equal((await client.post('/api/auth/setup', {
      clinicName: '하늘한의원', name: '김하늘', username: 'fix2_seed', password, demo: true,
    })).status, 200);
    const staff = (await client.get('/api/hr/staff')).data.rows.find((row) => row.role === 'manager');
    assert.equal((await client.patch('/api/hr/staff/' + staff.id, { address: '기존에 편집한 주소' })).status, 200);
    const cardsBefore = (await client.get('/api/hr/evidence')).data.rows;
    assert.equal(cardsBefore.length, 3);
    assert.equal((await instance.stop()).code, 0);
    instance = null;
    // When: 운영이 아닌 중지된 사본에 실제 CLI를 실행한다.
    const args = ['--disable-warning=ExperimentalWarning', 'scripts/prepare-fix2-examples.js',
      '--data-dir', dir, '--expected-owner', 'fix2_seed', '--apply'];
    const first = await execFile(process.execPath, args, { cwd: root, timeout: 30000, env: process.env });
    const second = await execFile(process.execPath, args, { cwd: root, timeout: 30000, env: process.env });
    assert.match(first.stdout, /FIX2_EXAMPLES_READY/);
    assert.match(second.stdout, /"profileCount":0,"cardCount":0/);
    // Then: 새 프로세스에서도 예시가 보이고 사용자가 고친 양식은 그대로다.
    instance = await startInstance(dir, env);
    const reader = new Client(instance.base);
    assert.equal((await reader.login('fix2_seed', password)).status, 200);
    const cardsAfter = (await reader.get('/api/hr/evidence')).data.rows;
    assert.deepEqual(cardsAfter.map((card) => card.id), cardsBefore.map((card) => card.id));
    assert.ok(cardsAfter.some((card) => card.targets.some((target) => target.completed && target.file)));
    assert.ok(cardsAfter.some((card) => card.targets.some((target) => !target.completed && !target.file)));
    const saved = (await reader.get('/api/hr/staff')).data.rows.find((row) => row.id === staff.id);
    assert.equal(saved.address, '기존에 편집한 주소');
    assert.doesNotMatch(JSON.stringify(cardsAfter), /가상/);
  } finally {
    if (instance) assert.equal((await instance.stop()).code, 0);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(fs.existsSync(dir), false);
  }
});
