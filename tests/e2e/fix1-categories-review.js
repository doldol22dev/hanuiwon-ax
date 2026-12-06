/* 이 파일이 하는 일: 임시 한의원에서 서식·교육 분류 CRUD와 리뷰 예시를 데스크톱·휴대폰 화면으로 확인합니다. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('../helpers');
const { launchBrowser, watchErrors } = require('./lib');
const { HANUIWON_REVIEW_TEMPLATES } = require('../../server/modules/comms/seed');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  if (!out) throw new Error('E2E_ARTIFACT_DIR가 필요합니다.');
  fs.mkdirSync(out, { recursive: true });
  let server, browser;
  try {
    server = await startServer({ demo: true, profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } });
    browser = await launchBrowser();
    const files = (await server.admin.get('/api/documents/files')).data.rows;
    const trainings = (await server.admin.get('/api/hr/trainings')).data.rows;
    const cases = [
      { menu: 'forms', scope: 'documents.file', used: files[0].category },
      { menu: 'training', scope: 'hr.training', used: trainings[0].category },
    ];
    for (const mobile of [false, true]) {
      const width = mobile ? 390 : 1440;
      const context = await browser.newContext({
        viewport: { width, height: mobile ? 844 : 1000 }, isMobile: mobile, hasTouch: mobile,
        permissions: ['clipboard-read', 'clipboard-write'],
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = watchErrors(page);
      let aiRequests = 0;
      await page.route('**/api/ai/run', (route) => { aiRequests++; return route.abort(); });
      await page.goto(server.base);
      await page.locator('input[name=username]').fill('admin');
      await page.locator('input[name=password]').fill('Admin1234!');
      await page.locator('button[type=submit]').click();
      await page.locator('.sidebar').waitFor({ state: 'attached' });
      for (const item of cases) {
        await page.goto(server.base + '/#/' + item.menu);
        await page.getByRole('link', { name: '분류 관리', exact: true }).click();
        await page.getByRole('button', { name: '분류 추가', exact: true }).waitFor();
        assert.ok(page.url().includes(item.scope));
        const name = `화면시험${width}`;
        await page.getByRole('button', { name: '분류 추가', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('input').first().fill(name);
        const created = page.waitForResponse((r) => r.url().endsWith('/api/catalogs/' + item.scope) && r.request().method() === 'POST');
        await dialog.getByRole('button', { name: '저장', exact: true }).click();
        const response = await created;
        assert.equal(response.status(), 201);
        const row = await response.json();
        let entry = page.locator('.list-item').filter({ has: page.getByText(name, { exact: true }) });
        await entry.getByRole('button', { name: '수정', exact: true }).click();
        await page.getByRole('dialog').locator('input').first().fill(name + '수정');
        const renamed = page.waitForResponse((r) => r.url().endsWith(encodeURIComponent(row.id)) && r.request().method() === 'PATCH');
        await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click();
        assert.equal((await renamed).status(), 200);
        entry = page.locator('.list-item').filter({ has: page.getByText(name + '수정', { exact: true }) });
        await entry.getByRole('button', { name: '삭제', exact: true }).click();
        const deleted = page.waitForResponse((r) => r.url().endsWith(encodeURIComponent(row.id)) && r.request().method() === 'DELETE');
        await page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true }).click();
        assert.equal((await deleted).status(), 200);
        await entry.waitFor({ state: 'detached' });
        // 새로고침으로 저장 결과를 다시 읽고, 이전 성공 알림이 오류 캡처를 덮지 않게 합니다.
        await page.reload();
        await page.getByRole('button', { name: '분류 추가', exact: true }).waitFor();
        const catalog = (await server.admin.get('/api/catalogs/' + item.scope)).data.rows.find((r) => r.id === item.used);
        const used = page.locator('.list-item').filter({ has: page.getByText(catalog.name, { exact: true }) });
        await used.getByRole('button', { name: '삭제', exact: true }).click();
        const rejected = page.waitForResponse((r) => r.url().endsWith(encodeURIComponent(catalog.id)) && r.request().method() === 'DELETE');
        await page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true }).click();
        assert.equal((await rejected).status(), 409);
        await page.getByText('이 분류를 사용하는 기록이 있어 삭제할 수 없습니다.', { exact: false }).waitFor();
        for (const theme of ['light', 'dark']) {
          await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
          await page.screenshot({ path: path.join(out, `${item.menu}-${width}-${theme}-used-blocked.png`) });
        }
        console.log('F02_BROWSER_PASS ' + JSON.stringify({ width, scope: item.scope, create: 201, rename: 200, unusedDelete: 200, usedDelete: 409 }));
      }
      await page.goto(server.base + '/#/comms?tab=review');
      await page.reload();
      const select = page.getByLabel('리뷰 상황 예시', { exact: true });
      await select.waitFor();
      assert.equal(await select.locator('option').count(), 9);
      const example = HANUIWON_REVIEW_TEMPLATES[8];
      await select.selectOption(example.id);
      const panel = page.locator('.card').filter({ has: select });
      await panel.getByText(example.review, { exact: true }).waitFor();
      await panel.getByRole('button', { name: '예시 답글 복사', exact: true }).nth(2).click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), example.replies[2].text);
      await panel.getByRole('button', { name: '리뷰 입력 예시로 사용', exact: true }).click();
      assert.equal(await page.locator('textarea').first().inputValue(), example.review);
      assert.equal(await page.getByRole('radio', { name: `${example.rating}점`, exact: true }).getAttribute('aria-checked'), 'true');
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
        await page.locator('textarea').first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(out, `review-input-${width}-${theme}.png`) });
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(out, `review-${width}-${theme}.png`) });
      }
      assert.equal(aiRequests, 0);
      assert.deepEqual(errors.filter((error) => !error.includes('409 (Conflict)')), []);
      console.log('F03_BROWSER_PASS ' + JSON.stringify({ width, examples: 9, copy: true, input: true, aiRequests }));
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    if (server) {
      const dataDir = server.dataDir;
      await server.close();
      console.log('CATEGORY_REVIEW_CLEANUP ' + JSON.stringify({ removed: !fs.existsSync(dataDir) }));
    }
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
