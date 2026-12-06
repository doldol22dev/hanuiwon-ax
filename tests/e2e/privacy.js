const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const notes = '환자명: 홍가람\n차트번호: aB-00017\n다음 근무자에게 전달하기로 결정했습니다.';
const bounded = (promise) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Expected browser event did not arrive')), 10000);
  promise.then(resolve, reject).finally(() => clearTimeout(timer));
});
async function shot(page, dir, name) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
  });
  await page.screenshot({ path: path.join(dir, name + '.png'), fullPage: true });
}
async function fresh(page, base) {
  await page.goto(base + '/#/minutes/new');
  await page.reload();
  await page.locator('textarea[maxlength="8000"]').fill(notes);
  await page.locator('input[maxlength="150"]').fill('가짜 복원 검증회의');
}
async function generate(page) {
  const response = page.waitForResponse((r) => r.url().endsWith('/api/ai/run') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'AI로 회의록 정리', exact: true }).click();
  const r = await response;
  assert.equal(r.status(), 200);
  await page.locator('.ai-panel-body').waitFor();
  const text = await page.locator('.ai-panel-body').textContent();
  assert.ok(text.includes('홍가람'));
  assert.ok(text.includes('aB-00017'));
  assert.equal(text.includes('DXP:'), false);
}

async function runPrivacy(page, base, { screenshotsDir, prefix = 'privacy' } = {}) {
  await fresh(page, base);
  await generate(page);
  assert.equal(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), '');
  assert.equal(await page.getByRole('textbox', { name: '회의 내용', exact: true }).inputValue(), '');
  await shot(page, screenshotsDir, prefix + '-review');
  const validation = page.waitForResponse((r) => r.url().endsWith('/api/ai/revalidate'));
  await page.getByRole('button', { name: '회의록에 넣기', exact: true }).click();
  assert.equal((await validation).status(), 200);
  await page.locator('.toast.success', { hasText: '회의록에 넣었습니다' }).waitFor();
  assert.match(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), /홍가람/);
  await shot(page, screenshotsDir, prefix + '-applied');

  // The same page/context edits its source after receiving the result.
  await fresh(page, base);
  await generate(page);
  await page.locator('textarea[maxlength="8000"]').fill(notes + '\n사용자가 직접 바꾼 최신 메모');
  await page.getByText('입력이나 원문이 바뀌었습니다.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: '회의록에 넣기', exact: true }).count(), 0);
  assert.equal(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), '');
  await shot(page, screenshotsDir, prefix + '-edited');

  // Hold a real response; invalidate the originating UI before releasing it.
  for (const action of ['cancel', 'edit', 'navigate']) {
    await fresh(page, base);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const finished = Promise.withResolvers();
    const handler = async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      started.resolve();
      await release.promise;
      try { await route.fulfill({ response }); }
      catch (e) { if (!/closed|aborted|disposed|Invalid InterceptionId/i.test(e.message)) throw e; }
      finally { finished.resolve(); }
    };
    await page.route('**/api/ai/run', handler);
    try {
      await page.getByRole('button', { name: 'AI로 회의록 정리', exact: true }).click();
      await bounded(started.promise);
      if (action === 'cancel') await shot(page, screenshotsDir, prefix + '-pending');
      const aborted = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/ai/run'));
      if (action === 'cancel') await page.locator('.ai-panel').getByRole('button', { name: '취소', exact: true }).click();
      if (action === 'edit') await page.locator('textarea[maxlength="8000"]').fill(notes + '\n응답 대기 중 직접 수정');
      if (action === 'navigate') await page.goto(base + '/#/board');
      await aborted;
      release.resolve();
      await bounded(finished.promise);
      if (action === 'cancel') await page.getByText('AI 요청을 취소했습니다.', { exact: false }).waitFor();
      if (action === 'edit') await page.getByText('입력이나 원문이 바뀌었습니다.', { exact: false }).waitFor();
      if (action === 'navigate') await fresh(page, base);
      assert.equal(await page.getByRole('button', { name: '회의록에 넣기', exact: true }).count(), 0);
      assert.equal(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), '');
      await shot(page, screenshotsDir, prefix + '-' + (action === 'cancel' ? 'cancelled' : action + '-late'));
    } finally {
      release.resolve();
      await page.unroute('**/api/ai/run', handler);
    }
  }

  // Stored source is changed through the actual API after response, before click.
  const saved = await page.evaluate(async (content) => {
    const { api } = await import('/js/api.js');
    return api.post('/documents/minutes', { title: '저장 원문 검증', meetingDate: '2026-10-18', content });
  }, notes);
  await page.goto(base + `/#/minutes/${saved.id}/edit`);
  await page.locator('textarea[maxlength="8000"]').fill(notes);
  await generate(page);
  await page.evaluate(async (id) => {
    const { api } = await import('/js/api.js');
    await api.patch(`/documents/minutes/${id}`, { content: '다른 편집자가 저장한 최신 운영 메모' });
  }, saved.id);
  const stale = page.waitForResponse((r) => r.url().endsWith('/api/ai/revalidate'));
  await page.getByRole('button', { name: '회의록에 넣기', exact: true }).click();
  assert.equal((await stale).status(), 409);
  await page.getByText('로그인 상태나 원문이 바뀌었습니다.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), '');
  await shot(page, screenshotsDir, prefix + '-stale');

  // The source can also change while the user is reading the overwrite dialog.
  await page.reload();
  await page.locator('textarea[maxlength="8000"]').fill(notes);
  await generate(page);
  await page.getByRole('button', { name: '회의록에 넣기', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.evaluate(async (id) => {
    const { api } = await import('/js/api.js');
    await api.patch(`/documents/minutes/${id}`, { content: '확인창을 읽는 사이에 다시 바뀐 원문' });
  }, saved.id);
  const changedDuringDialog = page.waitForResponse((r) => r.url().endsWith('/api/ai/revalidate'));
  await page.getByRole('dialog').getByRole('button', { name: '바꾸기', exact: true }).click();
  assert.equal((await changedDuringDialog).status(), 409);
  await page.getByText('로그인 상태나 원문이 바뀌었습니다.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: '요약', exact: true }).inputValue(), '');
  console.log('PRIVACY_BROWSER_OK manual-only, exact-restore, same-context-edit, cancel-late, edit-late, navigate-late, stored-source-stale, confirmation-stale');
}

module.exports = { runPrivacy, shot };
