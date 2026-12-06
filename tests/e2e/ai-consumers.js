const assert = require('node:assert/strict');

// Real application/demo HTTP, no route fixtures. Every useAI call site is listed,
// including the second comms.message editor and the custom result renderers.
async function runAiConsumers(page, base, { capture }) {
  const go = async (url) => { await page.goto(base + '/#/' + url); await page.reload(); };
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
  async function exercise(name, feature, open, trigger) {
    await open();
    const info = page.locator(`[data-ai-feature="${feature}"]`).filter({ visible: true });
    const before = info.locator('[data-ai-phase="before"]');
    await before.waitFor();
    assert.equal(await before.getAttribute('data-ai-mode'), 'demo');
    assert.equal(await before.getAttribute('data-demo-reason'), 'explicit_demo');
    assert.equal(await info.locator('[data-ai-capabilities="text-only"]').count(), 1);
    await capture('consumer-' + name + '-before');
    const done = page.waitForResponse((r) => r.url().endsWith('/api/ai/run') && r.request().method() === 'POST');
    await trigger();
    const response = await done;
    assert.equal(response.status(), 200, name);
    const body = await response.json();
    assert.equal(body.execution.demoReason, 'explicit_demo');
    const after = page.locator('[data-ai-phase="after"]').filter({ visible: true });
    await after.waitFor();
    assert.equal(await after.count(), 1, name + ' has one actual result path');
    await capture('consumer-' + name + '-demo');
    console.log('CONSUMER_PASS ' + name + ' ' + feature);
  }
  await exercise('board', 'board.polish', async () => {
    await go('board'); await click('새 글');
    await page.locator('.modal textarea').fill('가짜 운영 공지입니다. 내일 교육이 있습니다.');
  }, () => click('AI로 다듬기'));
  await exercise('checklists', 'checklists.suggest', async () => {
    await go('checklists?tab=templates'); await click('AI 항목 추천');
  }, () => click('항목 추천받기'));
  await exercise('script', 'comms.script', async () => {
    await go('comms'); await click('AI로 스크립트 만들기');
  }, () => click('스크립트 만들기'));
  await exercise('review', 'comms.review', async () => {
    await go('comms?tab=review');
    await page.locator('textarea[maxlength="2000"]').fill('직원분이 친절합니다. 대기 시간이 길었습니다.');
  }, () => click('답글 초안 3개 만들기'));
  await exercise('message', 'comms.message', async () => {
    await go('comms?tab=messages'); await click('AI로 문구 만들기');
    await page.locator('.modal textarea').fill('다음 수요일은 가짜 원내 교육으로 쉽니다.');
  }, () => click('문구 만들기'));
  await exercise('shorten', 'comms.message', async () => {
    await go('comms?tab=messages'); await click('새 템플릿');
    await page.locator('textarea.cm-body').fill('가짜 안내입니다. '.repeat(15));
  }, () => click('90바이트 단문으로 줄이기'));
  await exercise('writer', 'docs.write', async () => {
    await go('documents/new?kind=' + encodeURIComponent('공문'));
    await page.locator('form input.input').first().fill('가짜 원내 운영 교육 안내');
  }, () => click('AI로 초안 만들기'));
  await exercise('revise', 'docs.revise', async () => {
    await go('documents/new');
    await page.getByLabel('문서 본문', { exact: true }).fill('가짜 교육은 내일 합니다. 가짜 준비물을 점검합니다.');
  }, () => click('더 짧게'));
  await exercise('minutes', 'docs.minutes', async () => {
    await go('minutes/new');
    await page.locator('textarea[maxlength="8000"]').fill('내일 가짜 원내 교육을 하기로 결정했습니다.');
  }, () => click('AI로 회의록 정리'));
  await exercise('onboarding', 'hr.onboarding', async () => {
    await go('onboarding?tab=templates'); await click('AI로 항목 초안');
  }, () => click('항목 초안 만들기'));
  await exercise('invoice', 'inventory.parseInvoice', async () => {
    await go('inventory'); await click('거래명세서로 입고');
    await page.locator('.modal textarea').fill('가짜 거즈 10개 1000원');
  }, () => click('AI로 품목 인식'));
  await exercise('expenses', 'expenses.categorize', async () => {
    await go('expenses'); await click('CSV 가져오기');
    await page.locator('.modal textarea').fill('날짜,가맹점,금액\n2026-10-18,가짜 문구점,1000');
    await page.locator('.modal-footer').getByRole('button', { name: '미리보기', exact: true }).click();
  }, () => click('AI로 분류 추천'));
  await exercise('vendor', 'inventory.vendorMessage', async () => {
    await go('orders'); await click('발주서 만들기');
    const created = page.waitForResponse((r) => r.url().endsWith('/api/inventory/orders/auto') && r.request().method() === 'POST');
    await page.locator('.modal-footer button').last().click();
    assert.equal((await created).status(), 201);
    await go('orders');
    const href = await page.locator('a[href^="#/orders/"]').first().getAttribute('href');
    await go(href.slice(2));
  }, () => click('AI로 메시지 만들기'));
}

module.exports = { runAiConsumers };
