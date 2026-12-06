/*
 * 이 파일이 하는 일: 임시 한의원에서 달 이동 중 화면과 AI 문서의 본문·실행 안내 분리를 확인합니다.
 * 실제 API 키나 운영 자료는 쓰지 않으며, 시험 서버와 브라우저를 종료합니다.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startInstance, Client } = require('../helpers');
const { launchBrowser, watchErrors } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  if (!out) throw new Error('E2E_ARTIFACT_DIR가 필요합니다.');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(process.env.TMPDIR || path.resolve(__dirname, '../../tmp'), 'fix1-editor-'));
  let server;
  let browser;
  let releaseCalendar;
  try {
    server = await startInstance(dir, {
      DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a', DENTALAX_WORKSPACE_CHILD: 'true',
    });
    const client = new Client(server.base);
    assert.equal((await client.post('/api/auth/setup', {
      clinicName: '하늘한의원', name: '시험 관리자', username: 'fix1_editor', password: 'Fix1Editor2026!', demo: true,
    })).status, 200);
    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = watchErrors(page);
    await page.goto(server.base);
    await page.locator('input[name=username]').fill('fix1_editor');
    await page.locator('input[name=password]').fill('Fix1Editor2026!');
    await page.locator('button[type=submit]').click();
    await page.locator('.sidebar').waitFor();

    // Given: 12월 달력. 다음 달 응답을 정확한 이벤트로 잡아 보류한다.
    await page.goto(server.base + '/#/leave?tab=calendar&month=2026-12');
    await page.locator('.hr-cal-day').first().waitFor();
    let enteredCalendar;
    const entered = new Promise((resolve) => { enteredCalendar = resolve; });
    const gate = new Promise((resolve) => { releaseCalendar = resolve; });
    await page.route('**/api/hr/leave/calendar?month=2027-01', async (route) => {
      enteredCalendar();
      await gate;
      await route.continue();
    });
    // When: 연도 경계를 넘어가는 응답이 아직 오지 않은 순간.
    await page.getByRole('button', { name: '다음 달', exact: true }).click();
    await Promise.race([
      entered,
      page.getByText('화면을 그리는 중 문제가 생겼습니다.', { exact: false }).waitFor(),
    ]);
    const boundary = await page.getByText('화면을 그리는 중 문제가 생겼습니다.', { exact: false }).count();
    await page.screenshot({ path: path.join(out, 'leave-next-pending.png'), fullPage: true });
    // Then: 이전 달 자료로 새 달을 그리다가 오류가 나지 않는다.
    assert.equal(boundary, 0, '달 이동 응답 대기 중 화면 오류가 없어야 합니다.');
    const received = page.waitForResponse((r) => r.url().endsWith('/api/hr/leave/calendar?month=2027-01'));
    releaseCalendar();
    await received;
    await page.locator('.hr-cal-day').first().waitFor();
    assert.equal(await page.locator('.hr-cal-day').count(), 31);
    assert.match(await page.locator('.hr-monthnav-label').innerText(), /2027년 1월/);
    const previous = page.waitForResponse((r) => r.url().endsWith('/api/hr/leave/calendar?month=2026-12'));
    await page.getByRole('button', { name: '이전 달', exact: true }).click();
    await previous;
    await page.locator('.hr-cal-day').first().waitFor();
    assert.match(await page.locator('.hr-monthnav-label').innerText(), /2026년 12월/);
    console.log('F14_PASS delayed-next-month-and-year-boundary');
    if (process.env.FIX1_REPRO === 'leave') return;

    // Given: 실행 안내와 실제 결과를 가지는 문서 작성 화면.
    await page.goto(server.base + '/#/documents/new');
    const editor = page.getByRole('region', { name: '문서 편집기', exact: true });
    await editor.waitFor();
    await page.locator('form input.input').first().fill('치료실 마감 점검 안내');
    await page.locator('[data-ai-feature="docs.write"] [data-ai-readiness="ready"]').waitFor();
    const generated = page.waitForResponse((r) => r.url().endsWith('/api/ai/run'));
    await page.getByRole('button', { name: 'AI로 초안 만들기', exact: true }).click();
    assert.equal((await generated).status(), 200);
    await page.getByRole('button', { name: '편집기에 넣기', exact: true }).click();
    await page.getByText('AI 초안을 넣었습니다. 확인하고 고친 뒤 저장하세요.', { exact: true }).waitFor();
    const bodyInput = page.getByLabel('문서 본문', { exact: true });
    await bodyInput.fill((await bodyInput.inputValue()) + '\n\n마감 점검이 완료됬습니다.');
    const body = await bodyInput.inputValue();
    assert.ok(body.length > 10);
    assert.equal(await editor.locator('[data-ai-feature]').count(), 0, '실행 안내는 문서 편집기 밖에 있어야 합니다.');
    assert.equal(await page.locator('.docs-aside [data-ai-feature="docs.revise"]').count(), 1);
    // When: 편집기에 넣은 실제 결과를 저장한다.
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/documents/docs') && r.request().method() === 'POST');
    const openedSaved = page.waitForResponse((r) => /\/api\/documents\/docs\/\d+$/.test(r.url()) && r.request().method() === 'GET');
    await page.getByRole('button', { name: '문서함에 저장', exact: true }).click();
    const response = await saved;
    assert.equal(response.status(), 201);
    const doc = await response.json();
    // Then: 서버 저장 본문이 편집기 값과 정확히 같고 실행 안내 DOM이 저장 경로에 없다.
    assert.equal(doc.content, body);
    assert.doesNotMatch(doc.content, /저장된 실행 경로|공급자별 사용 한도|구독 연결은 보류/);
    console.log('F08_PASS apply-and-save-content-only');

    // Given: 첫 저장 뒤 서버에서 다시 불러온 기존 문서를 편집한다.
    const openedResponse = await openedSaved;
    assert.equal(openedResponse.status(), 200);
    assert.equal((await openedResponse.json()).content, body);
    await page.getByRole('button', { name: '편집', exact: true }).click();
    assert.equal(await bodyInput.inputValue(), body);
    await page.locator('[data-ai-feature="docs.revise"] [data-ai-readiness="ready"]').waitFor();
    const refined = page.waitForResponse((r) => r.url().endsWith('/api/ai/run') && r.request().postDataJSON().feature === 'docs.revise');
    await page.getByRole('button', { name: '맞춤법·문장 다듬기', exact: true }).click();
    const refinedResponse = await refined;
    assert.equal(refinedResponse.status(), 200);
    assert.equal(refinedResponse.request().postDataJSON().input.sourceId, doc.id);
    const refinement = await refinedResponse.json();
    assert.equal(refinement.demo, true, '실제 공급자 호출이 아닌 로컬 데모여야 합니다.');
    assert.equal(refinement.execution.mode, 'demo');
    assert.equal(refinement.data.content, body.replace('완료됬습니다.', '완료됐습니다.'));
    assert.ok(refinement.notice);
    assert.equal(refinement.data.content.includes(refinement.notice), false);
    const resultPanel = editor.locator('.docs-revise-box');
    const applyRefinement = resultPanel.getByRole('button', { name: '이 내용으로 바꾸기', exact: true });
    await applyRefinement.waitFor();
    // 안내가 편집 패널 안에서 보이는 것과 textarea 값에 섞이는 것은 별개다.
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
        const noticeVisible = await resultPanel.getByText(refinement.notice, { exact: true }).isVisible();
        const executionVisible = await resultPanel.locator('[data-ai-phase="after"]').isVisible();
        assert.equal(noticeVisible, true);
        assert.equal(executionVisible, true);
        assert.equal(await bodyInput.inputValue(), body, '적용 전에는 기존 본문을 바꾸지 않아야 합니다.');
        await editor.screenshot({ path: path.join(out, `document-refinement-${width}-${theme}.png`) });
        console.log('W2_NOTICE ' + JSON.stringify({ width, theme, noticeVisible, executionVisible, insideEditorPanel: true, separateFromBodyValue: true }));
      }
    }

    // When: 다듬은 결과를 적용하고 같은 문서를 PATCH로 다시 저장한다.
    const validated = page.waitForResponse((r) => r.url().endsWith('/api/ai/revalidate') && r.request().postDataJSON().feature === 'docs.revise');
    await applyRefinement.click();
    assert.equal((await validated).status(), 200);
    await page.getByText('본문을 바꿨습니다. 확인 후 저장하세요.', { exact: true }).waitFor();
    const refinedBody = await bodyInput.inputValue();
    assert.equal(refinedBody, refinement.data.content);
    assert.equal(refinedBody.includes(refinement.notice), false);
    const resaved = page.waitForResponse((r) => r.url().endsWith(`/api/documents/docs/${doc.id}`) && r.request().method() === 'PATCH');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const resavedResponse = await resaved;
    assert.equal(resavedResponse.status(), 200);
    assert.equal(resavedResponse.request().postDataJSON().content, refinedBody);
    const resavedDoc = await resavedResponse.json();
    assert.equal(resavedDoc.id, doc.id);
    assert.equal(resavedDoc.content, refinedBody);
    await page.getByText('저장했습니다.', { exact: true }).waitFor();
    assert.equal(await bodyInput.inputValue(), refinedBody);

    // Then: 새 HTTP 조회와 실제 새로고침 뒤에도 본문이 정확히 일치한다.
    const readBack = page.waitForResponse((r) => r.url().endsWith(`/api/documents/docs/${doc.id}`) && r.request().method() === 'GET');
    await page.reload();
    const readBackResponse = await readBack;
    assert.equal(readBackResponse.status(), 200);
    const persisted = await readBackResponse.json();
    assert.equal(persisted.content, refinedBody);
    assert.equal(persisted.content.includes(refinement.notice), false);
    await page.getByRole('button', { name: '편집', exact: true }).click();
    assert.equal(await bodyInput.inputValue(), persisted.content);
    console.log('W2_PASS saved-document-refine-apply-resave-readback ' + JSON.stringify({ id: doc.id, contentLength: refinedBody.length, demo: refinement.demo, noticeMixed: false }));
    await page.goto(server.base + '/#/vendors');
    await page.getByRole('button', { name: '거래처 추가', exact: true }).first().click();
    const vendorCategory = page.locator('.modal select').first();
    await vendorCategory.locator('option[value="재료상"]').waitFor({ state: 'attached' });
    assert.equal(await vendorCategory.inputValue(), '재료상');
    assert.equal(await vendorCategory.locator('option[value="재료상"]').innerText(), '한의용품');
    assert.equal(await vendorCategory.locator('option[value="기공소"]').count(), 0);
    await page.locator('.modal input[name="name"]').fill('새한의용품 예시');
    const vendorSaved = page.waitForResponse((r) => r.url().endsWith('/api/inventory/vendors') && r.request().method() === 'POST');
    await page.locator('.modal-footer').getByRole('button', { name: '추가', exact: true }).click();
    const vendorResponse = await vendorSaved;
    assert.equal(vendorResponse.status(), 201);
    const vendor = await vendorResponse.json();
    assert.equal(vendor.category, '재료상');
    assert.equal(vendor.catalog.name, '한의용품');
    console.log('F05_PASS vendor-display-and-stable-id');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
        await page.goto(server.base + '/#/documents/' + doc.id);
        await page.getByLabel('문서 제목', { exact: true }).waitFor();
        await page.screenshot({ path: path.join(out, `document-${width}-${theme}.png`), fullPage: true });
        await page.goto(server.base + '/#/leave?tab=calendar&month=2027-01');
        await page.locator('.hr-cal-day').first().waitFor();
        await page.screenshot({ path: path.join(out, `leave-${width}-${theme}.png`), fullPage: true });
        assert.equal(await page.getByText('화면을 그리는 중 문제가 생겼습니다.', { exact: false }).count(), 0);
        await page.goto(server.base + '/#/vendors');
        await page.locator('.vendor-card').first().waitFor();
        assert.doesNotMatch(await page.locator('main').innerText(), /재료상|기공소/);
        await page.screenshot({ path: path.join(out, `vendors-${width}-${theme}.png`), fullPage: true });
      }
    }
    assert.deepEqual(errors, []);
    console.log('EDITOR_LEAVE_PASS ' + JSON.stringify({ errors, screenshots: 17 }));
  } catch (error) {
    if (server) console.error('EDITOR_LEAVE_SERVER_LOG\n' + server.log());
    throw error;
  } finally {
    releaseCalendar?.();
    if (browser) await browser.close();
    if (server) assert.equal((await server.stop()).code, 0);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('EDITOR_LEAVE_CLEANUP ' + JSON.stringify({ removed: !fs.existsSync(dir) }));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
