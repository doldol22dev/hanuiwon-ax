/*
 * 이 파일이 하는 일: 같은 브라우저 context의 두 병원 로그인·자료·복원·종료 격리를 실제 화면에서 검증합니다.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServerProcess, setupAndLogin, watchErrors } = require('./lib');

async function runIsolation(browser, { port = 3981, screenshotsDir = path.join(os.tmpdir(), 'isolation-screenshots') } = {}) {
  fs.mkdirSync(screenshotsDir, { recursive: true });
  const servers = [];
  let context;
  let pages = [];
  try {
    for (const [i, label] of ['A', 'B'].entries()) {
      // 이 시나리오는 가입 관문이 아닌 서로 다른 단일 병원 앱의 기존 인증·복원 격리를 시험합니다.
      // 가입 관문과 그 독립 공간은 login-demo.js 및 workspaces.test.js에서 별도로 검증합니다.
      const server = await startServerProcess({ port: port + i, env: { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_WORKSPACE_CHILD: 'true' } });
      servers.push(server);
      const res = await fetch(server.base + '/api/auth/setup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clinicName: `가상 ${label} 한의원`, name: `${label}원장`, username: 'admin', password: 'Admin1234!', demo: false }),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(res.status, 200);
    }
    const [a, b] = servers;
    const titles = ['A 병원 전용 준비물 점검', 'B 병원 전용 소모품 점검'];
    const variants = [
      { name: 'desktop', viewport: { width: 1440, height: 900 } },
      { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
    ];
    for (const variant of variants) {
      const { name, ...device } = variant;
      // 병원마다 context를 만들면 호스트 쿠키 충돌을 놓치므로 반드시 하나를 공유합니다.
      context = await browser.newContext({ ...device, acceptDownloads: true });
      pages = [await context.newPage(), await context.newPage()];
      const errors = pages.map(watchErrors);
      for (const [i, page] of pages.entries()) {
        page.setDefaultTimeout(10000);
        await setupAndLogin(page, servers[i].base, { demo: false });
        assert.equal(page.context(), context);
      }
      const statuses = [];
      for (const page of pages) {
        statuses.push(await page.evaluate(async () => (await fetch('/api/auth/status')).json()));
      }
      assert.equal(statuses[0].user.name, 'A원장');
      assert.equal(statuses[1].user.name, 'B원장');
      const cookies = (await context.cookies()).filter((c) => c.name.startsWith('dx_session_'));
      assert.equal(cookies.length, 2);
      assert.notEqual(cookies[0].name, cookies[1].name);
      assert.ok(cookies.every((c) => c.httpOnly && c.sameSite === 'Strict' && c.domain === '127.0.0.1'));
      console.log('SAME_CONTEXT_COOKIES ' + JSON.stringify({ viewport: name, names: cookies.map((c) => c.name), contextsForBothHospitals: 1 }));

      for (const [i, page] of pages.entries()) {
        await page.goto(servers[i].base + '/#/board');
        await page.locator('.page-header').getByRole('button', { name: '새 글', exact: true }).click();
        if (name === 'desktop') {
          await page.fill('.modal input[name=title]', titles[i]);
          await page.fill('.modal textarea', `${i === 0 ? 'A' : 'B'} 병원의 가상 업무만 기록합니다.`);
          const [saved] = await Promise.all([
            page.waitForResponse((r) => r.url().endsWith('/api/board/posts') && r.request().method() === 'POST'),
            page.locator('.modal-footer button:has-text("등록")').click(),
          ]);
          assert.equal(saved.status(), 201);
          await page.waitForURL(/#\/board\/\d+/);
          await page.locator('.prose').waitFor();
        } else {
          // 다른 context에서도 같은 병원 자료가 보이며, 취소는 새 글을 만들지 않습니다.
          await page.getByRole('button', { name: '취소', exact: true }).click();
          await page.locator('.modal-backdrop').waitFor({ state: 'hidden' });
        }
        const data = await page.evaluate(async () => (await fetch('/api/board/posts')).json());
        assert.equal(data.total, 1);
        assert.equal(data.rows[0].title, titles[i]);
        assert.ok(!JSON.stringify(data).includes(titles[1 - i]));
        await page.goto(servers[i].base + '/#/board');
        await page.getByText(titles[i], { exact: true }).waitFor();
      }
      console.log('DISTINCT_BROWSER_RECORDS_PASS ' + name);

      // context에 양쪽 쿠키가 실제로 공존하는 상태에서 직접 잘못된 요청을 보냅니다.
      for (const [i, server] of servers.entries()) {
        const other = 1 - i;
        const cookie = cookies.find((c) => c.name === `dx_session_${JSON.parse(fs.readFileSync(path.join(server.dataDir, 'instance.json'))).instanceId.replace(/-/g, '')}`);
        const foreignCookie = cookies.find((c) => c.name !== cookie.name);
        assert.equal((await context.request.get(server.base + '/api/board/posts', {
          headers: { cookie: `${foreignCookie.name}=${foreignCookie.value}` },
        })).status(), 401);
        assert.equal((await context.request.post(server.base + '/api/board/posts', {
          headers: { 'x-csrf-token': statuses[other].csrfToken }, data: { kind: 'notice', title: '거부' },
        })).status(), 403);
        assert.equal((await context.request.post(server.base + '/api/board/posts', {
          headers: { origin: servers[other].base, 'x-csrf-token': statuses[i].csrfToken }, data: { kind: 'notice', title: '거부' },
        })).status(), 403);
      }
      console.log('CROSS_COOKIE_CSRF_ORIGIN_DENIED ' + name);

      async function capture(page, suffix) {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
        });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), variant.viewport.width);
        const file = path.join(screenshotsDir, `${name}-${suffix}.png`);
        await page.screenshot({ path: file });
        console.log('SCREENSHOT ' + file);
      }
      for (const theme of ['light', 'dark']) {
        for (const [i, page] of pages.entries()) {
          await page.evaluate(async (t) => (await import('/js/store.js')).setTheme(t), theme);
          await capture(page, `${i === 0 ? 'A' : 'B'}-records-${theme}`);
        }
        await pages[1].goto(b.base + '/#/admin/backup');
        const field = pages[1].getByLabel('식별자 없는 옛 백업의 출처 확인', { exact: true });
        await field.waitFor();
        assert.equal(await field.inputValue(), '');
        await field.fill('출처 미확인');
        await capture(pages[1], `B-backup-${theme}`);
        await pages[1].goto(b.base + '/#/board');
        await pages[1].getByText(titles[1], { exact: true }).waitFor();
      }

      const saved = await context.request.post(a.base + '/api/admin/backups', {
        headers: { 'x-csrf-token': statuses[0].csrfToken }, data: {},
      });
      assert.equal(saved.status(), 201);
      const backup = await saved.json();
      const file = await context.request.get(a.base + `/api/admin/backups/${backup.name}/download`);
      assert.equal(file.status(), 200);
      await pages[1].goto(b.base + '/#/admin/backup');
      await pages[1].getByLabel('식별자 없는 옛 백업의 출처 확인', { exact: true }).waitFor();
      const foreignFile = { name: 'foreign-clinic-a.db', mimeType: 'application/octet-stream', buffer: await file.body() };
      async function openRestoreDialog() {
        // 확인창의 초기화 effect가 끝나 자동 초점을 줄 때까지 기다립니다.
        // DOM만 나타난 순간 입력하면 기존 ConfirmHost의 지연 초기화가 입력을 지울 수 있습니다.
        await pages[1].evaluate(() => {
          window.__p2DialogReady = new Promise((resolve, reject) => {
            const onFocus = (e) => {
              if (!e.target.matches('.modal input')) return;
              clearTimeout(timer);
              document.removeEventListener('focusin', onFocus, true);
              resolve();
            };
            const timer = setTimeout(() => {
              document.removeEventListener('focusin', onFocus, true);
              reject(new Error('복원 확인창 자동 초점 시간 초과'));
            }, 10000);
            document.addEventListener('focusin', onFocus, true);
          });
        });
        await pages[1].locator('input[type=file]').setInputFiles(foreignFile);
        await pages[1].evaluate(() => window.__p2DialogReady);
      }
      await openRestoreDialog();
      await pages[1].locator('.modal').waitFor();
      // 취소를 먼저 확인하여 실수로 복원이 실행되지 않는지 확인합니다.
      await capture(pages[1], 'B-restore-confirmation');
      await pages[1].getByRole('button', { name: '취소', exact: true }).click();
      await pages[1].locator('.modal-backdrop').waitFor({ state: 'hidden' });
      const before = await (await context.request.get(b.base + '/api/admin/backups')).json();
      assert.equal(before.backups.filter((x) => x.reason === 'prerestore').length, 0);
      await openRestoreDialog();
      await pages[1].locator('.modal input').fill('복원');
      const [rejected] = await Promise.all([
        pages[1].waitForResponse((r) => r.url().includes('/api/admin/backups/upload') && r.request().method() === 'POST'),
        pages[1].locator('.modal-footer button:has-text("복원")').click(),
      ]);
      assert.equal(rejected.status(), 409);
      await pages[1].locator('.toast').filter({ hasText: '다른 병원' }).waitFor();
      await capture(pages[1], 'B-foreign-backup-denied');
      const after = await (await context.request.get(b.base + '/api/admin/backups')).json();
      assert.deepEqual(after.backups, before.backups);
      assert.equal((await (await context.request.get(b.base + '/api/board/posts')).json()).rows[0].title, titles[1]);
      console.log('FOREIGN_UPLOAD_UI_DENIED_BEFORE_REPLACEMENT ' + name);

      await pages[0].locator('.topbar .menu-wrap > button').click();
      const loggedOut = pages[0].waitForResponse((r) => r.url().endsWith('/api/auth/logout'));
      await pages[0].getByText('로그아웃', { exact: true }).click();
      assert.equal((await loggedOut).status(), 200);
      await pages[0].locator('.auth-card').waitFor();
      const remaining = (await context.cookies()).filter((c) => c.name.startsWith('dx_session_'));
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].value, cookies.find((c) => c.name === remaining[0].name).value);
      await pages[1].goto(b.base + '/#/board');
      await pages[1].getByText(titles[1], { exact: true }).waitFor();
      assert.equal((await pages[1].evaluate(async () => (await fetch('/api/auth/status')).json())).user.name, 'B원장');
      await capture(pages[1], 'B-after-A-logout');
      console.log('A_LOGOUT_B_QUERY_PASS ' + name);
      if (name === 'mobile') {
        await a.stop();
        await pages[1].reload();
        await pages[1].getByText(titles[1], { exact: true }).waitFor();
        assert.equal((await pages[1].evaluate(async () => (await fetch('/api/board/posts')).json())).total, 1);
        await capture(pages[1], 'B-after-A-shutdown');
        console.log('A_SHUTDOWN_B_BROWSER_QUERY_PASS');
      }
      // 직접 거부된 업로드 409 한 건만 브라우저 콘솔의 예상 오류입니다.
      assert.deepEqual(errors[0], []);
      assert.equal(errors[1].length, 1);
      assert.match(errors[1][0], /^\[console\].*status of 409/);
      await context.close();
      context = null;
    }
    console.log('BROWSER_ISOLATION_PASS desktop/mobile same-context pairs, records, cookies, foreign restore, logout, shutdown');
  } catch (e) {
    for (const [i, page] of pages.entries()) {
      if (!page.isClosed()) await page.screenshot({ path: path.join(screenshotsDir, `failure-${i}.png`) });
    }
    throw e;
  } finally {
    if (context) await context.close();
    for (const server of servers) await server.stop();
  }
}

module.exports = { runIsolation };
