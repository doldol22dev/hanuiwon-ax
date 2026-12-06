/*
 * 이 파일이 하는 일: 별도 한의원 자료에서 대표원장·대상 직원·비대상 직원·실장의 실제 교육 증빙 사용을 시험합니다.
 * 운영 자료나 API 키는 사용하지 않으며 시험 서버·브라우저·임시 자료를 정리합니다.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { startInstance, Client, makeUser } = require('../helpers');
const { launchBrowser } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  assert.ok(out, 'E2E_ARTIFACT_DIR가 필요합니다.');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(process.env.TMPDIR, 'hf2-'));
  const password = crypto.randomBytes(20).toString('hex') + '!A';
  let server;
  let browser;
  const pageErrors = [];
  const contexts = [];
  async function login(username, secret) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 500) pageErrors.push(`HTTP ${response.status()} ${response.url()}`);
    });
    await page.goto(server.base);
    await page.locator('input[name=username]').fill(username);
    await page.locator('input[name=password]').fill(secret);
    await page.locator('button[type=submit]').click();
    await page.locator('.sidebar').waitFor();
    return page;
  }
  async function capture(page, name) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
          document.documentElement.style.colorScheme = value;
        }, theme);
        await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
        await page.screenshot({ path: path.join(out, `${name}-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
        if (name === 'retention-editor' && width === 390) {
          const modalBody = page.locator('.modal-body');
          await modalBody.evaluate((element) => { element.scrollTop = element.scrollHeight; });
          await page.screenshot({ path: path.join(out, `${name}-${width}-${theme}-end.png`), animations: 'disabled' });
        }
        const dimensions = await page.evaluate(() => ({
          client: document.documentElement.clientWidth,
          scroll: document.documentElement.scrollWidth,
        }));
        assert.ok(dimensions.scroll <= dimensions.client + 1, `${name}: 문서 가로 넘침 ${JSON.stringify(dimensions)}`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  try {
    server = await startInstance(dir, {
      DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a', DENTALAX_WORKSPACE_CHILD: 'true',
    });
    const admin = new Client(server.base);
    assert.equal((await admin.post('/api/auth/setup', {
      clinicName: '하늘한의원', name: '김하늘', username: 'fix2_owner', password, demo: true,
    })).status, 200);
    const staff = await makeUser(admin, { name: '정수연', role: 'staff', username: 'fix2_staff', jobTitle: '간호조무사' });
    const other = await makeUser(admin, { name: '한지우', role: 'staff', username: 'fix2_other', jobTitle: '코디네이터' });
    const manager = await makeUser(admin, { name: '이서진', role: 'manager', username: 'fix2_manager', jobTitle: '실장' });
    browser = await launchBrowser();
    const ownerPage = await login('fix2_owner', password);
    await ownerPage.goto(server.base + '/#/training?tab=evidence');
    await ownerPage.getByRole('button', { name: '증빙 카드 만들기', exact: true }).waitFor();
    await capture(ownerPage, 'owner-initial');
    // Given: 대표원장이 직접 새 카드를 만들고 대상을 지정한다.
    await ownerPage.getByRole('button', { name: '증빙 카드 만들기', exact: true }).click();
    await ownerPage.locator('input[name=evidenceName]').fill('개인정보보호 교육 제출');
    await ownerPage.locator('input[name=evidenceDueDate]').fill('2026-12-15');
    await ownerPage.getByLabel('교육 안내', { exact: true }).fill('교육 후 수료증을 PDF로 등록해 주세요.');
    await ownerPage.getByLabel('정수연 · 간호조무사', { exact: true }).check();
    await capture(ownerPage, 'owner-card-editor');
    const created = ownerPage.waitForResponse((response) => response.url().endsWith('/api/hr/evidence') && response.request().method() === 'POST');
    await ownerPage.getByRole('button', { name: '카드 저장', exact: true }).click();
    const createResponse = await created;
    assert.equal(createResponse.status(), 201);
    const card = await createResponse.json();
    await ownerPage.getByRole('region', { name: '개인정보보호 교육 제출', exact: true }).waitFor();
    assert.ok((await admin.get('/api/hr/evidence')).data.rows.some((row) => row.id === card.id));
    console.log('REQ2_OWNER_CREATE_PASS');

    // Given: 다른 직원만 지정된 카드는 대상 직원에게도 보이지 않아야 한다.
    const hidden = await admin.post('/api/hr/evidence', {
      name: '다른 직원 대상 법정교육', dueDate: '2026-12-20', instructions: '', userIds: [other.id],
    });
    assert.equal(hidden.status, 201);
    const staffPage = await login('fix2_staff', 'Newpass123!');
    assert.equal(await staffPage.locator('.sidebar a[href="#/staff"]').count(), 0);
    await staffPage.goto(server.base + '/#/training?tab=evidence');
    await staffPage.getByRole('region', { name: '개인정보보호 교육 제출', exact: true }).waitFor();
    assert.equal(await staffPage.getByRole('region', { name: '다른 직원 대상 법정교육', exact: true }).count(), 0);
    const staffCards = await staff.client.get('/api/hr/evidence');
    assert.deepEqual(staffCards.data.rows.map((row) => row.id), [card.id]);
    const completed = staffPage.waitForResponse((response) => response.url().endsWith(`/api/hr/evidence/${card.id}/submission`));
    await staffPage.getByLabel('교육 완료', { exact: true }).click();
    assert.equal((await completed).status(), 200);
    await staffPage.getByRole('checkbox', { name: '교육 완료', exact: true, checked: true }).waitFor();
    await staffPage.getByLabel('수료증 파일', { exact: true }).setInputFiles({
      name: '수료증.pdf', mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'),
    });
    const uploaded = staffPage.waitForResponse((response) => response.url().endsWith(`/api/hr/evidence/${card.id}/file`) && response.request().method() === 'POST');
    await staffPage.getByRole('button', { name: '수료증 등록', exact: true }).click();
    assert.equal((await uploaded).status(), 201);
    await staffPage.getByRole('button', { name: '수료증.pdf', exact: true }).waitFor();
    await staffPage.getByRole('checkbox', { name: '교육 완료', exact: true, checked: true }).waitFor();
    const submitted = (await staff.client.get('/api/hr/evidence')).data.rows[0].targets[0];
    assert.equal(submitted.completed, true);
    assert.ok(submitted.file.id);
    const fileId = submitted.file.id;
    const ownDownload = staffPage.waitForEvent('download');
    await staffPage.getByRole('button', { name: '수료증.pdf', exact: true }).click();
    const ownFile = await ownDownload;
    assert.equal(await ownFile.failure(), null);
    await capture(staffPage, 'staff-submitted');
    console.log('REQ2_STAFF_OWN_CARD_UPLOAD_COMPLETE_PASS');

    // When: 비대상 직원이 파일의 정확한 주소를 직접 연다.
    const otherPage = await login('fix2_other', 'Newpass123!');
    await otherPage.goto(server.base + '/#/training?tab=evidence');
    await otherPage.getByRole('region', { name: '다른 직원 대상 법정교육', exact: true }).waitFor();
    assert.equal(await otherPage.getByRole('region', { name: '개인정보보호 교육 제출', exact: true }).count(), 0);
    const forbiddenFile = await otherPage.goto(server.base + `/api/hr/evidence/files/${fileId}`);
    assert.ok([403, 404].includes(forbiddenFile.status()));
    assert.doesNotMatch(await otherPage.locator('body').innerText(), /%PDF/);
    assert.ok([403, 404].includes((await other.client.get('/api/hr/evidence/files/' + fileId)).status));
    assert.equal((await other.client.get('/api/hr/staff')).status, 403);
    console.log('REQ2_OTHER_CARD_AND_DIRECT_FILE_DENIED_PASS status=' + forbiddenFile.status());

    // Given: 실장은 전체 현황을 보되 직원관리에는 접근하지 못한다.
    const managerPage = await login('fix2_manager', 'Newpass123!');
    assert.equal(await managerPage.locator('.sidebar a[href="#/staff"]').count(), 0);
    await managerPage.goto(server.base + '/#/training?tab=evidence');
    await managerPage.getByRole('region', { name: '개인정보보호 교육 제출', exact: true }).waitFor();
    await managerPage.getByRole('region', { name: '다른 직원 대상 법정교육', exact: true }).waitFor();
    await managerPage.getByRole('combobox', { name: '교육별 모아보기', exact: true }).selectOption(String(card.id));
    await managerPage.getByRole('combobox', { name: '직원별 모아보기', exact: true }).selectOption(String(staff.id));
    const archiveEvent = managerPage.waitForEvent('download');
    await managerPage.getByRole('button', { name: '선택한 증빙 모아받기', exact: true }).click();
    const archive = await archiveEvent;
    assert.equal(await archive.failure(), null);
    await archive.saveAs(path.join(out, 'filtered-certificates.tar.gz'));
    const filtered = await manager.client.get(`/api/hr/evidence/export?cardId=${card.id}&userId=${staff.id}`);
    assert.equal(filtered.status, 200);
    const bundle = require('node:zlib').gunzipSync(filtered.data);
    assert.match(bundle.toString('utf8'), /%PDF-1.4/);
    assert.match(bundle.toString('utf8'), /정수연/);
    assert.doesNotMatch(bundle.toString('utf8'), /다른 직원 대상 법정교육/);
    assert.equal((await manager.client.get('/api/hr/staff')).status, 403);
    await capture(managerPage, 'manager-status');
    await managerPage.goto(server.base + '/#/staff');
    assert.equal(await managerPage.getByRole('heading', { name: '직원관리', exact: true }).count(), 0);
    console.log('REQ2_MANAGER_ALL_AND_FILTERED_DOWNLOAD_PASS REQ1_MANAGER_DENIED_PASS');

    // Given: 제출 완료된 직원의 카드. When: 원장이 대상에서 제외한다.
    await ownerPage.goto(server.base + '/#/training?tab=evidence');
    const evidenceCard = ownerPage.getByRole('region', { name: '개인정보보호 교육 제출', exact: true });
    await evidenceCard.getByRole('button', { name: '카드 수정', exact: true }).click();
    await ownerPage.getByLabel('정수연 · 간호조무사', { exact: true }).uncheck();
    await ownerPage.getByLabel('한지우 · 코디네이터', { exact: true }).check();
    await capture(ownerPage, 'retention-editor');
    const excludedResponse = ownerPage.waitForResponse((response) =>
      response.url().endsWith(`/api/hr/evidence/${card.id}`) && response.request().method() === 'PUT');
    await ownerPage.getByRole('button', { name: '카드 저장', exact: true }).click();
    assert.equal((await excludedResponse).status(), 200);
    await evidenceCard.getByText('대상에서 제외됨(보관)', { exact: true }).waitFor();
    await capture(ownerPage, 'retention-owner');
    const retained = (await admin.get(`/api/hr/evidence/${card.id}`)).data.targets.find((t) => t.userId === staff.id);
    assert.equal(retained.active, false);
    assert.equal(retained.completed, true);
    assert.equal(retained.file.id, fileId);
    assert.equal(retained.submittedAt, submitted.submittedAt);
    const ownerRetainedDownload = ownerPage.waitForEvent('download');
    await evidenceCard.getByRole('button', { name: '수료증.pdf', exact: true }).click();
    assert.equal(await (await ownerRetainedDownload).failure(), null);

    // Then: 실장의 직원별 모아보기에서도 보관 표시와 내려받기가 유지된다.
    await managerPage.goto(server.base + '/#/training?tab=evidence');
    await managerPage.getByRole('combobox', { name: '직원별 모아보기', exact: true }).selectOption(String(staff.id));
    await managerPage.getByText('대상에서 제외됨(보관)', { exact: true }).waitFor();
    const managerRetainedDownload = managerPage.waitForEvent('download');
    await managerPage.getByRole('button', { name: '수료증.pdf', exact: true }).click();
    assert.equal(await (await managerRetainedDownload).failure(), null);
    const retainedArchive = managerPage.waitForEvent('download');
    await managerPage.getByRole('button', { name: '선택한 증빙 모아받기', exact: true }).click();
    assert.equal(await (await retainedArchive).failure(), null);
    await capture(managerPage, 'retention-manager');
    await staffPage.reload();
    await staffPage.getByRole('heading', { name: '교육 이수', exact: true }).waitFor();
    const hiddenList = await staff.client.get('/api/hr/evidence');
    assert.ok(!hiddenList.data.rows.some((r) => r.id === card.id));
    assert.equal((await staff.client.get(`/api/hr/evidence/files/${fileId}`)).status, 404);
    console.log('RETENTION_EXCLUDED_MANAGER_DOWNLOAD_STAFF_DENIED_PASS');

    // When: 다시 편집해도 보관 대상을 자동 선택하지 않고, 직접 추가하면 기존 제출을 잇는다.
    await evidenceCard.getByRole('button', { name: '카드 수정', exact: true }).click();
    assert.equal(await ownerPage.getByLabel('정수연 · 간호조무사', { exact: true }).isChecked(), false);
    await ownerPage.getByLabel('정수연 · 간호조무사', { exact: true }).check();
    const restoredResponse = ownerPage.waitForResponse((response) =>
      response.url().endsWith(`/api/hr/evidence/${card.id}`) && response.request().method() === 'PUT');
    await ownerPage.getByRole('button', { name: '카드 저장', exact: true }).click();
    assert.equal((await restoredResponse).status(), 200);
    await staffPage.reload();
    await staffPage.getByRole('button', { name: '수료증.pdf', exact: true }).waitFor();
    await staffPage.getByRole('checkbox', { name: '교육 완료', checked: true, exact: true }).waitFor();
    assert.deepEqual((await staff.client.get(`/api/hr/evidence/${card.id}`)).data.targets[0], submitted);
    await capture(staffPage, 'retention-restored');
    console.log('RETENTION_REASSIGN_CONTINUES_PASS');

    await ownerPage.goto(server.base + '/#/staff');
    await ownerPage.getByRole('heading', { name: '직원관리', exact: true }).waitFor();
    await ownerPage.getByLabel('기존 사용자 계정', { exact: true }).selectOption(String(staff.id));
    await ownerPage.getByLabel('개인 연락처', { exact: true }).fill('010-0000-1201');
    await ownerPage.getByLabel('주소', { exact: true }).fill('서울시 한빛구 솔빛로 12');
    await ownerPage.getByLabel('생년월일', { exact: true }).fill('1994-05-12');
    await ownerPage.getByLabel('입사일', { exact: true }).fill('2025-03-03');
    const staffSaved = ownerPage.waitForResponse((response) => response.url().endsWith('/api/hr/staff/' + staff.id) && response.request().method() === 'PATCH');
    await ownerPage.getByRole('button', { name: '저장', exact: true }).click();
    assert.equal((await staffSaved).status(), 200);
    const profile = (await admin.get('/api/hr/staff')).data.rows.find((row) => row.id === staff.id);
    assert.equal(profile.phone, '010-0000-1201');
    assert.equal(profile.address, '서울시 한빛구 솔빛로 12');
    assert.equal(profile.birthDate, '1994-05-12');
    await capture(ownerPage, 'owner-staff');
    await ownerPage.getByRole('button', { name: '비상연락망', exact: true }).click();
    await ownerPage.getByRole('cell', { name: '010-0000-1201', exact: true }).waitFor();
    const contactDialog = ownerPage.getByRole('dialog');
    assert.doesNotMatch(await contactDialog.innerText(), /서울시 한빛구|1994-05-12/);
    const contacts = (await admin.get('/api/hr/staff/contacts')).data.rows;
    assert.deepEqual(Object.keys(contacts[0]).sort(), ['jobTitle', 'name', 'phone']);
    await capture(ownerPage, 'owner-contacts');
    await ownerPage.emulateMedia({ media: 'print' });
    await ownerPage.evaluate(() => document.body.classList.add('printing-modal'));
    await contactDialog.getByRole('cell', { name: '010-0000-1201', exact: true }).waitFor();
    assert.equal(await ownerPage.getByRole('heading', { name: '직원관리', exact: true }).isVisible(), false);
    assert.equal(await ownerPage.getByLabel('주소', { exact: true }).isVisible(), false);
    await ownerPage.screenshot({ path: path.join(out, 'contacts-print.png'), fullPage: true });
    await ownerPage.evaluate(() => document.body.classList.remove('printing-modal'));
    await ownerPage.emulateMedia({ media: 'screen' });
    console.log('REQ1_OWNER_FORM_SAVE_PASS REQ3_CONTACTS_ONLY_PRINT_PASS');
    assert.deepEqual(pageErrors, []);
    console.log('BROWSER_ERRORS=0');
    console.log('FIX2_BROWSER_PASS');
  } catch (error) {
    const pages = contexts.flatMap((context) => context.pages());
    if (pages.length) {
      await pages[pages.length - 1].screenshot({ path: path.join(out, 'failure.png'), fullPage: true });
      console.error('PAGE_ERRORS', JSON.stringify(pageErrors));
    }
    throw error;
  } finally {
    for (const context of contexts) await context.close();
    if (browser) await browser.close();
    if (server) assert.equal((await server.stop()).code, 0);
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(fs.existsSync(dir), false);
    console.log('FIX2_CLEANUP browser=closed server=exited temp=removed');
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
