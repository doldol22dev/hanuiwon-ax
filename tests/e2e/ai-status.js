const assert = require('node:assert/strict');

const request = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
  const { api } = await import('/js/api.js');
  return api[method](url, body);
}, { method, url, body });

async function runAiStatus(page, base, { provider, capture = async () => {} }) {
  const response = (suffix, method = 'POST') => page.waitForResponse((r) => r.url().endsWith('/api' + suffix) && r.request().method() === method);
  const row = () => page.locator('[data-key-provider="openai"]');
  const save = async () => {
    const done = response('/admin/ai', 'PUT');
    await page.getByRole('button', { name: 'AI 설정 저장', exact: true }).click();
    const result = await done;
    assert.equal(result.status(), 200);
    return result.json();
  };
  const test = async () => {
    const done = response('/admin/ai/test');
    await row().getByRole('button', { name: '연결 테스트', exact: true }).click();
    return done;
  };
  const openBoard = async () => {
    await page.goto(base + '/#/board');
    await page.getByRole('button', { name: '새 글', exact: true }).click();
    await page.locator('.modal textarea').fill('가짜 운영 공지입니다. 내일 회의 안내를 작성해 주세요.');
    await page.locator('.modal [data-ai-mode]').waitFor();
  };
  const runBoard = async () => {
    const done = response('/ai/run');
    await page.getByRole('button', { name: 'AI로 다듬기', exact: true }).click();
    return done;
  };
  let settings = (await request(page, 'get', '/admin/ai')).settings;
  await request(page, 'put', '/admin/ai', { ...settings, provider: 'demo' });
  await page.goto(base + '/#/admin/ai');
  await row().waitFor();
  assert.equal(await row().getAttribute('data-key-state'), 'missing');
  assert.equal(await row().getAttribute('data-connection-state'), 'unchecked');
  await capture('admin-demo');

  await page.getByRole('button', { name: /OpenAI/, exact: false }).filter({ has: page.locator('strong') }).click();
  await page.getByLabel('openai fast 모델', { exact: true }).fill('p4-fast-unpriced');
  const callsBeforeKey = provider.calls.length;
  await row().locator('input[type="password"]').fill('fake-p4-browser-key-only');
  const keySaved = response('/admin/ai/key', 'PUT');
  await row().getByRole('button', { name: '저장', exact: true }).click();
  const keyBody = await (await keySaved).json();
  assert.equal(keyBody.connections.openai.selected, false);
  await page.locator('[data-key-provider="openai"][data-key-state="saved"]').waitFor();
  assert.equal(await page.getByLabel('openai fast 모델', { exact: true }).inputValue(), 'p4-fast-unpriced');
  assert.equal(provider.calls.length, callsBeforeKey);
  await capture('admin-draft-key-saved');
  settings = (await save()).settings;
  assert.equal(settings.models.openai.fast, 'p4-fast-unpriced');
  await page.locator('[data-ai-mode="api"][data-ai-provider="openai"]').waitFor();
  assert.equal(await row().getAttribute('data-connection-state'), 'unchecked');

  assert.equal((await test()).status(), 200);
  await page.locator('[data-key-provider="openai"][data-connection-state="confirmed"]').waitFor();
  assert.equal(provider.calls.at(-1).body.model, 'p4-fast-unpriced');
  assert.equal((await row().textContent()).includes('P4_FAKE_REPLY_MARKER'), false);
  await capture('admin-confirmed');
  const callsBeforeReplace = provider.calls.length;
  await row().locator('input[type="password"]').fill('fake-p4-browser-replacement-key');
  const replaced = response('/admin/ai/key', 'PUT');
  await row().getByRole('button', { name: '저장', exact: true }).click();
  await replaced;
  await page.locator('[data-key-provider="openai"][data-connection-state="unchecked"]').waitFor();
  assert.equal(provider.calls.length, callsBeforeReplace);

  // Unsaved models never reach a connection test.
  await page.getByLabel('openai smart 모델', { exact: true }).fill('p4-smart-draft');
  assert.equal((await test()).status(), 200);
  assert.equal(provider.calls.at(-1).body.model, 'p4-fast-unpriced');
  await save();
  await page.locator('[data-key-provider="openai"][data-connection-state="unchecked"]').waitFor();
  await capture('admin-model-invalidated');

  provider.mode = 'fail';
  const failed = await test();
  assert.ok(failed.status() >= 400);
  const failure = await failed.json();
  assert.equal(failure.error.connection.state, 'failed');
  await page.locator('[data-key-provider="openai"][data-connection-state="failed"]').waitFor();
  await capture('admin-failed');
  provider.mode = 'ok';
  provider.mode = 'hold';
  const testEntered = provider.nextCall();
  const testAborted = provider.nextAbort();
  await row().getByRole('button', { name: '연결 테스트', exact: true }).click();
  await testEntered;
  await capture('admin-checking');
  const cancelledTest = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/admin/ai/test'));
  await row().getByRole('button', { name: '연결 확인 취소', exact: true }).click();
  await cancelledTest;
  await testAborted;
  await capture('admin-cancelled');
  provider.mode = 'ok';

  const address = page.getByRole('textbox', { name: 'OpenAI 호환 서버 주소 (선택)', exact: true });
  await address.fill('https://unapproved.invalid/v1');
  const rejectedAddress = response('/admin/ai', 'PUT');
  await page.getByRole('button', { name: 'AI 설정 저장', exact: true }).click();
  const rejection = await rejectedAddress;
  assert.equal(rejection.status(), 400);
  assert.equal((await rejection.json()).error.kind, 'address_policy');
  await capture('admin-address-error');
  await address.fill(settings.openaiBaseUrl || '');

  await openBoard();
  assert.equal((await runBoard()).status(), 200);
  await page.locator('.ai-panel-body [data-ai-mode="api"]').waitFor();
  assert.ok((await page.locator('.ai-panel').textContent()).includes('미산정'));
  await capture('shared-api-unpriced');
  await page.keyboard.press('Escape');
  await page.goto(base + '/#/admin/usage');
  await page.locator('.stat').first().waitFor();
  assert.ok((await page.locator('.stats').textContent()).includes('미산정'));
  assert.equal(await page.locator('.progress.green').count(), 0);
  await capture('usage-unpriced');
  await page.goto(base + '/#/');
  await page.locator('.dash-grid').waitFor();
  assert.ok((await page.locator('.stats').textContent()).includes('미산정'));
  assert.equal((await page.locator('.stats').textContent()).includes('undefined'), false);
  await capture('dashboard-unpriced');

  provider.mode = 'fail';
  await openBoard();
  assert.ok((await runBoard()).status() >= 400);
  await page.locator('.modal [data-ai-mode="error"]').waitFor();
  assert.equal(await page.locator('.modal .ai-panel-body').count(), 0);
  await capture('shared-api-error');
  await page.keyboard.press('Escape');
  provider.mode = 'ok';

  await page.goto(base + '/#/assistant');
  await page.locator('.asst-input').fill('가짜 규정의 휴게 시간은 언제인가요?');
  const answered = response('/ai/run');
  await page.getByRole('button', { name: '질문', exact: true }).click();
  assert.equal((await answered).status(), 200);
  await page.locator('.asst-a [data-ai-mode="api"]').waitFor();
  assert.ok((await page.locator('.asst-a').textContent()).includes('미산정'));
  await capture('assistant-api-unpriced');
  provider.mode = 'fail';
  await page.locator('.asst-input').fill('가짜 공급자 오류를 확인합니다.');
  const assistantFailed = response('/ai/run');
  await page.getByRole('button', { name: '질문', exact: true }).click();
  assert.ok((await assistantFailed).status() >= 400);
  await page.locator('.asst-turn').last().locator('[data-ai-mode="error"]').waitFor();
  assert.equal(await page.locator('.asst-turn').last().locator('[data-ai-mode="demo"]').count(), 0);
  await capture('assistant-api-error');
  provider.mode = 'ok';

  // Subscribe to provider entry before triggering the UI request, then abort it.
  provider.mode = 'hold';
  const entered = provider.nextCall();
  const aborted = provider.nextAbort();
  await page.locator('.asst-input').fill('가짜 취소 요청입니다.');
  await page.getByRole('button', { name: '질문', exact: true }).click();
  await entered;
  const failedRequest = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/ai/run'));
  await page.getByRole('button', { name: '취소', exact: true }).click();
  await failedRequest;
  await aborted;
  assert.equal(await page.locator('.asst-turn').last().locator('[data-ai-mode="api"]').count(), 0);
  await capture('assistant-cancelled');
  provider.mode = 'ok';

  settings = (await request(page, 'get', '/admin/ai')).settings;
  await request(page, 'del', '/admin/ai/key/openai');
  await page.goto(base + '/#/assistant');
  await page.reload();
  await page.locator('.asst-compose [data-demo-reason="key_missing"]').waitFor();
  await page.locator('.asst-input').fill('가짜 규정의 휴게 시간은 언제인가요?');
  const demo = response('/ai/run');
  await page.getByRole('button', { name: '질문', exact: true }).click();
  assert.equal((await demo).status(), 200);
  await page.locator('.asst-a [data-demo-reason="key_missing"]').waitFor();
  await capture('assistant-key-missing-demo');

  // Contract fixtures exercise unreadable-key rendering only. Serializer behavior
  // is independently covered by the server owner's tests, not these interceptions.
  const unreadable = (execution) => ({ ...execution, mode: 'demo', demoReason: 'key_unreadable', keyState: 'unreadable' });
  const statusFixture = async (route) => {
    const original = await route.fetch();
    const body = await original.json();
    body.execution = unreadable(body.execution);
    await route.fulfill({ response: original, json: body });
  };
  const runFixture = async (route) => {
    const original = await route.fetch();
    const body = await original.json();
    body.execution = unreadable(body.execution);
    body.notice = '';
    await route.fulfill({ response: original, json: body });
  };
  const adminFixture = async (route) => {
    const original = await route.fetch();
    const body = await original.json();
    body.keys.openai = { saved: true, readable: false, state: 'unreadable', updatedAt: null };
    body.connections.openai.keyState = 'unreadable';
    body.execution = unreadable(body.execution);
    await route.fulfill({ response: original, json: body });
  };
  const callsBeforeFixture = provider.calls.length;
  await page.route('**/api/admin/ai', adminFixture);
  await page.goto(base + '/#/admin/ai');
  await page.locator('[data-key-provider="openai"][data-key-state="unreadable"]').waitFor();
  assert.equal(await row().getByRole('button', { name: '연결 테스트', exact: true }).isDisabled(), true);
  await capture('fixture-admin-unreadable');
  await page.unroute('**/api/admin/ai', adminFixture);
  await page.route('**/api/ai/status?*', statusFixture);
  await page.route('**/api/ai/run', runFixture);
  await page.goto(base + '/#/assistant');
  await page.locator('.asst-compose [data-demo-reason="key_unreadable"]').waitFor();
  await page.locator('.asst-input').fill('가짜 규정의 휴게 시간은 언제인가요?');
  const unreadableResponse = response('/ai/run');
  await page.getByRole('button', { name: '질문', exact: true }).click();
  assert.equal((await unreadableResponse).status(), 200);
  await page.locator('.asst-a [data-demo-reason="key_unreadable"]').waitFor();
  await capture('fixture-assistant-unreadable');
  assert.equal(provider.calls.length, callsBeforeFixture);
  await page.unroute('**/api/ai/status?*', statusFixture);
  await page.unroute('**/api/ai/run', runFixture);
  await request(page, 'put', '/admin/ai', { ...settings, provider: 'demo' });
}

async function runAiReadiness(page, base, { capture = async () => {} } = {}) {
  const { once, EventEmitter } = require('node:events');
  let failedLookups = 0;
  await page.goto(base + '/#/board');
  await page.evaluate(async () => {
    const { refreshAiStatus } = await import('/js/ui/ai.js');
    await refreshAiStatus();
  });
  for (const feature of ['board.polish', 'assistant.ask']) for (const scenario of ['held', 'failed']) {
    const events = new EventEmitter();
    let release;
    let failing = scenario === 'failed';
    const held = new Promise((resolve) => { release = resolve; });
    const pattern = '**/api/ai/status?feature=' + feature;
    const entered = once(events, 'held', { signal: AbortSignal.timeout(10000) });
    const intercept = async (route) => {
      if (failing) {
        failedLookups++;
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'status_unavailable', message: '시험용 상태 조회 실패입니다.' } }) });
        return;
      }
      events.emit('held');
      await held;
      await route.continue();
    };
    await page.route(pattern, intercept);
    try {
      await page.evaluate(() => {
        const original = window.fetch;
        window.__readinessPosts = [];
        window.__restoreReadinessFetch = () => { window.fetch = original; };
        window.fetch = (input, init) => {
          if (new URL(String(input), location.href).pathname === '/api/ai/run' && init?.method === 'POST') {
            window.__readinessPosts.push(JSON.parse(init.body));
          }
          return original(input, init);
        };
      });
      if (feature === 'board.polish') {
        await page.goto(base + '/#/board');
        await page.getByRole('button', { name: '새 글', exact: true }).click();
        await page.locator('.modal textarea').fill('허구 운영 공지입니다.');
        // Mount the actual hook independently so a disabled button cannot hide
        // a missing run() boundary guard. No product handler is replaced.
        await page.evaluate(async () => {
          const { html, render } = await import('/js/lib.js');
          const { useAI } = await import('/js/ui/ai.js');
          const host = document.createElement('div');
          document.body.append(host);
          function Probe() {
            window.__readinessAI = useAI('board.polish');
            return null;
          }
          render(html`<${Probe} />`, host);
          window.__removeReadinessProbe = () => { render(null, host); host.remove(); };
        });
      } else {
        await page.goto(base + '/#/assistant');
        await page.locator('.asst-input').fill('허구 규정의 휴게 시간은 언제인가요?');
      }
      const info = feature === 'board.polish'
        ? page.locator('.modal [data-ai-feature="board.polish"]')
        : page.locator('.asst-compose [data-ai-feature="assistant.ask"]');
      const button = feature === 'board.polish'
        ? page.getByRole('button', { name: 'AI로 다듬기', exact: true })
        : page.getByRole('button', { name: '질문', exact: true });
      const attempt = async () => {
        if (feature === 'board.polish') {
          await page.evaluate(() => window.__readinessAI.run({ kind: 'notice', text: '허구 운영 공지입니다.' }));
          await button.evaluate((element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
        } else {
          await page.locator('.asst-input').press('Enter');
          await page.locator('.asst-compose').evaluate((element) => element.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
          const chip = page.locator('.asst-chip').first();
          if (await chip.count()) {
            assert.equal(await chip.isDisabled(), true);
            await chip.evaluate((element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
          }
        }
        assert.equal(await page.evaluate(() => window.__readinessPosts.length), 0, feature + ' transmitted while status ' + scenario);
        assert.equal(await button.isDisabled(), true, feature + ' action must remain disabled');
      };
      if (failing) {
        await info.locator('[data-ai-status-retry]').waitFor();
        await attempt();
        await capture('readiness-' + feature.replace('.', '-') + '-failed');
        failing = false;
        await info.locator('[data-ai-status-retry]').click();
      }
      await entered;
      await attempt();
      await info.locator('[data-ai-readiness="loading"]').waitFor();
      await capture('readiness-' + feature.replace('.', '-') + '-' + scenario + '-pending');
      release();
      await info.locator('[data-ai-phase="before"]').waitFor();
      assert.equal(await page.evaluate(() => window.__readinessPosts.length), 0, feature + ' must not auto-run when status arrives');
      assert.equal(await button.isEnabled(), true);
      const done = page.waitForResponse((r) => r.url().endsWith('/api/ai/run') && r.request().method() === 'POST');
      if (feature === 'assistant.ask') await page.locator('.asst-input').press('Enter');
      else await button.click();
      const response = await done;
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).execution.demoReason, 'explicit_demo');
      await page.locator('[data-ai-phase="after"]').filter({ visible: true }).first().waitFor();
      assert.equal(await page.evaluate(() => window.__readinessPosts.length), 1, feature + ' must send exactly the intended run');
      await capture('readiness-' + feature.replace('.', '-') + '-' + scenario + '-recovered');
      console.log('READINESS_PASS ' + JSON.stringify({ feature, scenario, blockedPosts: 0, intendedPosts: 1 }));
    } finally {
      release();
      await page.evaluate(() => {
        window.__removeReadinessProbe?.();
        delete window.__removeReadinessProbe;
        delete window.__readinessAI;
        window.__restoreReadinessFetch?.();
        delete window.__restoreReadinessFetch;
        delete window.__readinessPosts;
      });
      await page.unroute(pattern, intercept);
      await page.goto(base + '/#/');
      await page.locator('.dash-grid').waitFor();
    }
  }
  return { failedLookups };
}

module.exports = { runAiStatus, runAiReadiness };
