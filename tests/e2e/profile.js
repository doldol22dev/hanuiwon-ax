/*
 * 이 파일이 하는 일: 실제 설정 저장 후 메뉴·빠른 이동·직접 주소가 같은 기능과 권한을 따르는지 확인합니다.
 * 요청 응답과 화면 상태를 기다리며, 시간 지연이나 실제 AI 호출은 사용하지 않습니다.
 */
const assert = require('node:assert/strict');

async function saveProfile(page, status = 200) {
  if (status === 200) {
    await page.evaluate(async () => {
      const { sessionStore } = await import('/js/store.js');
      window.__p1ProfileApplied = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { unsubscribe(); reject(new Error('공통 profile 상태 반영 시간 초과')); }, 15000);
        const unsubscribe = sessionStore.subscribe((s) => {
          clearTimeout(timer);
          unsubscribe();
          resolve(s.profile);
        });
      });
    });
  }
  const response = page.waitForResponse((r) => r.url().endsWith('/api/admin/profile') && r.request().method() === 'PUT');
  await page.getByRole('button', { name: '업종·사용 기능 저장', exact: true }).click();
  const r = await response;
  assert.equal(r.status(), status);
  const body = await r.json();
  if (status === 200) {
    // 저장 전에 구독한 공통 상태 변경을 받아, 응답과 같은 값인지 확인합니다.
    assert.deepEqual(await page.evaluate(() => window.__p1ProfileApplied), body);
    await page.locator('form button[type=submit]:not([disabled])').waitFor();
    assert.equal(await page.inputValue('select[name=industry]'), body.industry);
    assert.equal(await page.inputValue('select[name=configuration]'), body.configuration);
  } else {
    await page.locator('form .callout.danger[role=alert]').waitFor();
  }
  return body;
}

async function openProfile(page, base) {
  await page.goto(base + '/#/admin/profile');
  await page.locator('select[name=industry]').waitFor();
}

async function runProfile(page, base) {
  await openProfile(page, base);
  await page.selectOption('select[name=industry]', 'hanuiwon');
  assert.deepEqual(await page.locator('select[name=configuration] option').evaluateAll((els) => els.map((el) => el.value)), ['a']);
  await page.selectOption('select[name=configuration]', 'a');
  const han = await saveProfile(page);
  assert.equal(han.features['facility.sterilization'], false);
  assert.deepEqual(han.connections.manuals, { status: 'disabled', active: false });
  assert.equal(await page.locator('.nav a[href="#/sterilization"]').count(), 0);
  for (const route of ['equipment', 'compliance']) {
    assert.equal(await page.locator(`.nav a[href="#/${route}"]`).count(), 1);
  }
  await page.keyboard.press('Control+k');
  await page.getByLabel('화면 검색', { exact: true }).fill('멸균');
  assert.equal(await page.locator('.palette-item').count(), 0);
  await page.getByRole('dialog').getByRole('button', { name: '닫기', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  let disabledRequests = 0;
  const watch = (r) => { if (r.url().includes('/api/facility/sterilization')) disabledRequests++; };
  page.on('request', watch);
  for (const route of ['sterilization', 'sterilization?tab=month', 'sterilization/1']) {
    await page.goto(`${base}/#/${route}`);
    await page.locator('#main .empty-title').waitFor();
    assert.equal(await page.locator('#main .tabs, #main form').count(), 0);
  }
  page.off('request', watch);
  assert.equal(disabledRequests, 0);
  const equipment = await (await page.request.get(base + '/api/facility/equipment')).json();
  const sterilizer = equipment.rows.find((e) => e.category === '멸균기');
  assert.ok(sterilizer);
  await page.goto(`${base}/#/equipment/${sterilizer.id}`);
  await page.locator('.fx-kv').waitFor();
  assert.equal(await page.locator('#main a[href="#/sterilization"]').count(), 0);
  await page.goto(base + '/#/compliance');
  await page.locator('.fx-stat-grid').waitFor();
  await page.goto(base + '/#/');
  await page.locator('.dash-grid').waitFor();
  assert.equal(await page.locator('#main a[href^="#/sterilization"]').count(), 0);

  await openProfile(page, base);
  assert.deepEqual(await page.locator('select[name=configuration] option').evaluateAll((els) => els.map((el) => el.value)), ['a']);
  await page.selectOption('select[name="facility.sterilization"]', 'true');
  const custom = await saveProfile(page);
  assert.equal(custom.features['facility.sterilization'], true);
  assert.deepEqual(custom.connections.clinical, { status: 'disabled', active: false });
  await page.locator('.nav a[href="#/sterilization"]').waitFor();

  // 잘못된 값과 깨진 JSON도 실제 UI 저장에서 서버의 400을 표시하고 현재 설정을 유지해야 합니다.
  await page.locator('select[name=configuration]').evaluate((el) => el.add(new Option('invalid', 'invalid')));
  await page.selectOption('select[name=configuration]', 'invalid');
  await saveProfile(page, 400);
  let stored = await (await page.request.get(base + '/api/admin/profile')).json();
  assert.equal(stored.configuration, 'a');
  await page.selectOption('select[name=configuration]', 'a');
  await page.route('**/api/admin/profile', async (route) => {
    if (route.request().method() === 'PUT') await route.continue({ postData: '{' });
    else await route.continue();
  });
  await saveProfile(page, 400);
  await page.unroute('**/api/admin/profile');

  // 전체 기능을 꺼도 관리 권한을 잃거나 기능이 권한을 부여하지는 않습니다.
  await page.selectOption('select[name=industry]', 'dental');
  for (const key of Object.keys(custom.features)) await page.selectOption(`select[name="${key}"]`, 'false');
  const off = await saveProfile(page);
  assert.ok(Object.values(off.features).every((v) => v === false));
  assert.deepEqual(await page.locator('.nav a').evaluateAll((els) => els.map((e) => e.getAttribute('href'))), ['#/', '#/catalogs', '#/admin']);
  const disabled = ['board', 'checklists', 'comms', 'inventory', 'orders', 'vendors', 'documents', 'minutes', 'forms', 'schedule', 'leave', 'training', 'onboarding', 'equipment', 'sterilization', 'compliance', 'expenses', 'assistant'];
  for (const route of disabled) {
    await page.goto(`${base}/#/${route}`);
    await page.locator('#main .empty-title').waitFor();
    assert.equal(await page.locator('#main .page-title').count(), 0, route);
  }
  await page.goto(base + '/#/');
  await page.locator('.dash-grid').waitFor();
  assert.equal(await page.locator('#main a').count(), 1); // 관리 AI 사용량만 유지
  assert.equal(await page.locator('#main a[href="#/admin/usage"]').count(), 1);
  await page.keyboard.press('Control+k');
  assert.deepEqual(await page.locator('.palette-item').allTextContents().then((xs) => xs.map((x) => x.trim())), ['대시보드', '업무 분류', '관리', '내 정보']);
  await page.getByRole('dialog').getByRole('button', { name: '닫기', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await openProfile(page, base);
  await page.getByRole('button', { name: '사용 기능을 업종 기본값으로', exact: true }).click();
  const restored = await saveProfile(page);
  assert.equal(restored.industry, 'dental');
  assert.equal(restored.configuration, 'a');
  assert.ok(Object.values(restored.features).every((v) => v === true));
  await page.locator('.nav a[href="#/sterilization"]').waitFor();
}

module.exports = { runProfile, saveProfile, openProfile };
