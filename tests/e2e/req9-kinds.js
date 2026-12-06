/* req-9 전용 작은 UI 스모크. 공통 기능 E2E와 운영 자료는 다루지 않습니다. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startInstance, Client } = require('../helpers');
const { launchBrowser } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  assert.ok(out);
  assert.equal(process.env.TMPDIR, path.resolve(__dirname, '../../tmp/f1'));
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, 'rq9-'));
  const password = crypto.randomBytes(20).toString('hex') + '!A';
  let server, browser;
  const errors = [];
  try {
    server = await startInstance(dir, { DENTALAX_WORKSPACE_CHILD: 'true', DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a' });
    const admin = new Client(server.base);
    await admin.setupAdmin({ username: 'req9-owner', password, demo: true,
      profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } });
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(server.base);
    await page.locator('input[name=username]').fill('req9-owner');
    await page.locator('input[name=password]').fill(password);
    await page.locator('button[type=submit]').click();
    await page.locator('.sidebar').waitFor();
    async function capture(name) {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const theme of ['light', 'dark']) {
          await page.evaluate(t => { document.documentElement.dataset.theme = t; document.documentElement.style.colorScheme = t; }, theme);
          await page.screenshot({ path: path.join(out, `${name}-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${name} ${width}: horizontal overflow`);
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    // Given: 기존 종류 카드가 있는 새 격리 병원
    await page.goto(server.base + '/#/documents');
    await page.locator('.docs-kind').first().waitFor();
    await capture('initial');
    await page.getByRole('link', { name: '문서 종류 관리', exact: true }).click();
    await page.getByRole('button', { name: '분류 추가', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[name=name]').fill('한의원공용업무절차와내부직원안내서');
    await dialog.getByLabel('아이콘', { exact: true }).selectOption('book-open');
    await dialog.getByLabel('기본 작성 형식', { exact: true }).selectOption('공문');
    await capture('kind-editor');
    // When: UI로 종류 추가·수정하고 새 카드로 문서 작성
    const created = page.waitForResponse(r => r.url().endsWith('/api/catalogs/documents.kind') && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    const response = await created;
    assert.equal(response.status(), 201);
    const kind = await response.json();
    assert.equal(kind.icon, 'book-open');
    assert.equal(kind.writingFormat, '공문');
    const row = page.locator('.list-item').filter({ hasText: kind.name });
    await row.getByRole('button', { name: '수정', exact: true }).click();
    await dialog.locator('input[name=name]').fill('운영 절차와 직원 안내');
    await dialog.getByLabel('기본 작성 형식', { exact: true }).selectOption('업무 매뉴얼');
    const updated = page.waitForResponse(r => r.url().endsWith('/' + kind.id) && r.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    assert.equal((await updated).status(), 200);
    await page.getByRole('link', { name: 'AI 문서 작성으로 돌아가기', exact: true }).click();
    const card = page.locator('.docs-kind').filter({ hasText: '운영 절차와 직원 안내' });
    await card.waitFor();
    await capture('custom-card');
    await card.click();
    await page.getByRole('heading', { name: '새 문서', exact: true }).waitFor();
    assert.ok(page.url().includes(kind.id));
    await page.getByRole('textbox', { name: '문서 제목', exact: true }).fill('마감 점검 절차');
    await page.getByRole('textbox', { name: '문서 본문', exact: true }).fill('공용 문서 확인 후 소모품을 정리합니다.');
    const saved = page.waitForResponse(r => r.url().endsWith('/api/documents/docs') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '문서함에 저장', exact: true }).click();
    const savedResponse = await saved;
    assert.equal(savedResponse.status(), 201);
    const doc = await savedResponse.json();
    // Then: 저장 내용·참조 삭제 차단·이동 후 삭제가 정상
    assert.equal(doc.kind, kind.id);
    assert.equal(doc.catalog.writingFormat, '업무 매뉴얼');
    assert.equal((await admin.del('/api/catalogs/documents.kind/' + kind.id)).status, 409);
    assert.equal((await admin.patch('/api/documents/docs/' + doc.id, { kind: '기타' })).status, 200);
    await page.goto(server.base + '/#/catalogs?scope=documents.kind');
    const toDelete = page.locator('.list-item').filter({ hasText: '운영 절차와 직원 안내' });
    await toDelete.getByRole('button', { name: '삭제', exact: true }).click();
    const deleted = page.waitForResponse(r => r.url().endsWith('/' + kind.id) && r.request().method() === 'DELETE');
    await page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true }).click();
    assert.equal((await deleted).status(), 200);
    await page.goto(server.base + '/#/documents');
    await page.locator('.docs-kind').first().waitFor();
    assert.equal(await page.locator('.docs-kind').filter({ hasText: '운영 절차와 직원 안내' }).count(), 0);
    assert.equal((await admin.get('/api/documents/docs/' + doc.id)).data.content, doc.content);
    assert.deepEqual(errors, []);
    console.log('REQ9_UI_SMOKE_PASS create_edit_card_save_referenced_delete_move_delete; browser_errors=0; widths=1440,390; themes=light,dark');
  } finally {
    if (browser) await browser.close();
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
