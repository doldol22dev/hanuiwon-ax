/* 이 파일은 격리 한의원에서 회의록의 한국어 날짜·담당자 안내·수동 보완·저장을 실제로 시험합니다. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startInstance, Client } = require('../helpers');
const { launchBrowser } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  assert.ok(out, 'E2E_ARTIFACT_DIR가 필요합니다.');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(process.env.TMPDIR, 'hm2-'));
  const password = crypto.randomBytes(20).toString('hex') + '!A';
  let server, browser, page;
  let loggedIn = false;
  const errors = [];
  async function capture(name) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
        await page.screenshot({ path: path.join(out, `${name}-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  async function runAi() {
    const finished = page.waitForResponse(response => response.url().endsWith('/api/ai/run') &&
      response.request().postDataJSON()?.feature === 'docs.minutes');
    await page.getByRole('button', { name: 'AI로 회의록 정리', exact: true }).click();
    const response = await finished;
    assert.equal(response.status(), 200);
    const data = (await response.json()).data;
    assert.equal(data.actionItems[0].due, '2027-11-15');
    await page.getByLabel('AI 할 일 검토', { exact: true }).waitFor();
    return data;
  }
  try {
    server = await startInstance(dir, {
      DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a', DENTALAX_WORKSPACE_CHILD: 'true',
    });
    const admin = new Client(server.base);
    assert.equal((await admin.post('/api/auth/setup', {
      clinicName: '하늘한의원', name: '김하늘', username: 'fix2_minutes', password, demo: true,
    })).status, 200);
    browser = await launchBrowser();
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${response.url()}`); });
    await page.goto(server.base);
    await page.locator('input[name=username]').fill('fix2_minutes');
    await page.locator('input[name=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.locator('.sidebar').waitFor();
    loggedIn = true;
    await page.goto(server.base + '/#/minutes/new');
    await page.getByLabel(/^회의 제목/).fill('연말 침구실 점검 회의');
    await page.getByLabel(/^회의 날짜/).fill('2026-12-31');
    await page.getByLabel('회의 메모', { exact: true }).fill(
      '- 김수진 담당 침구실 점검표를 11월 15일까지 작성\n- 김수진 담당 다음 주 금요일까지 소모품 재고 확인',
    );
    const unassigned = await runAi();
    assert.equal(unassigned.actionItems[0].owner, '');
    await page.getByRole('status', { name: '담당자 확인 안내' }).waitFor();
    await page.getByRole('status', { name: '기한 확인 안내' }).waitFor();
    await capture('minutes-review-unassigned');

    await page.getByRole('group', { name: '참석자 고르기' }).getByRole('button', { name: '김수진', exact: true }).click();
    const assigned = await runAi();
    assert.equal(assigned.actionItems[0].owner, '김수진');
    const review = page.getByLabel('AI 할 일 검토', { exact: true });
    await review.getByLabel('할 일 1 담당자', { exact: true }).waitFor();
    assert.equal(await review.getByLabel('할 일 1 담당자', { exact: true }).inputValue(), '김수진');
    assert.equal(await page.getByRole('status', { name: '담당자 확인 안내' }).count(), 0);
    await review.getByLabel('할 일 2 수동 날짜', { exact: true }).fill('2027-01-08');
    await capture('minutes-review-assigned');
    await page.getByRole('button', { name: '회의록에 넣기', exact: true }).click();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/documents/minutes') && response.request().method() === 'POST');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const response = await saved;
    assert.equal(response.status(), 201);
    const data = await response.json();
    assert.equal(data.actionItems[0].owner, '김수진');
    assert.equal(data.actionItems[0].due, '2027-11-15');
    assert.equal(data.actionItems[1].manualDate, '2027-01-08');
    assert.equal(data.actionItems[1].due, '2027-01-08');
    await page.waitForURL(url => url.hash === `#/minutes/${data.id}`);
    await page.getByRole('heading', { name: '연말 침구실 점검 회의', exact: true }).waitFor();
    await capture('minutes-saved');
    const readback = await admin.get(`/api/documents/minutes/${data.id}`);
    assert.equal(readback.data.actionItems[0].due, '2027-11-15');
    assert.equal(readback.data.actionItems[1].due, '2027-01-08');
    assert.deepEqual(errors, []);
    console.log('REQ10_BROWSER_PASS missing_owner_notice=shown unsupported_date_notice=shown korean_date=2027-11-15 manual_date=2027-01-08 saved=verified errors=0');
  } catch (error) {
    if (loggedIn) await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: true });
    throw error;
  } finally {
    if (browser) await browser.close();
    if (server) assert.equal((await server.stop()).code, 0);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(fs.existsSync(dir), false);
    console.log('REQ10_CLEANUP browser=closed server=exited temp=removed');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
