/*
 * 이 파일이 하는 일: 실제 브라우저에서 한의원 로그인·회원가입·데모·설정 화면을 검증합니다.
 * 공유 서버가 아닌 실행별 임시 자료를 사용하고 화면 근거를 지정 폴더에 남깁니다.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startInstance } = require('../helpers');
const { launchBrowser } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  if (!out) throw new Error('E2E_ARTIFACT_DIR에 화면 근거 폴더를 지정하세요.');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(__dirname, '../../tmp/login-demo-browser-'));
  const server = await startInstance(dir, { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a' });
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => { if (response.status() >= 500) errors.push(`${response.status()} ${response.url()}`); });
  const checks = [];
  async function capture(state) {
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.evaluate((mode) => document.documentElement.setAttribute('data-theme', mode), theme);
      await page.screenshot({ path: path.join(out, `${state}-${width}-${theme}.png`), fullPage: true, animations: 'disabled' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state}/${width}: 가로 넘침`);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  }
  async function login(username, password) {
    await page.locator('input[name=username]').fill(username);
    await page.locator('input[name=password]').fill(password);
    const done = page.waitForResponse((r) => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.locator('button[type=submit]').click();
    return done;
  }
  try {
    // Given: 빈 자료의 한의원 진입 서버. When: 새 브라우저로 접속. Then: 설정 대신 로그인.
    await page.goto(server.base);
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
    assert.equal(await page.locator('input[name=clinicName]').count(), 0);
    await page.getByRole('button', { name: '회원가입', exact: true }).waitFor();
    await capture('login');
    checks.push('fresh-login-first');

    assert.equal((await login('nobody', 'Wrong2026!')).status(), 401);
    await page.locator('.callout').filter({ hasText: '아이디 또는 비밀번호' }).waitFor();
    await capture('login-error');
    checks.push('failed-login-feedback');

    const state = await (await context.request.get(server.base + '/api/auth/status')).json();
    assert.equal((await login(state.demoAccount.username, state.demoAccount.password)).status(), 200);
    await page.locator('.sidebar').waitFor();
    await page.locator('.topbar-title').filter({ hasText: '데모' }).waitFor();
    await page.locator('.page-header').waitFor();
    await capture('demo-dashboard');
    checks.push('demo-no-forced-setup');

    await page.goto(server.base + '/#/board');
    await page.locator('.page-header').waitFor();
    const posts = await (await context.request.get(server.base + '/api/board/posts')).json();
    assert.ok(posts.total >= 3);
    await page.getByText(posts.rows[0].title, { exact: false }).first().waitFor();
    await capture('demo-board');
    console.log('DEMO_POSTS ' + JSON.stringify(posts.rows.map(({ kind, title, authorName, dueDate }) => ({ kind, title, authorName, dueDate }))));
    const staff = await (await context.request.get(server.base + '/api/admin/users')).json();
    console.log('DEMO_STAFF ' + JSON.stringify(staff.users.map(({ name, jobTitle }) => ({ name, jobTitle }))));
    checks.push('demo-posts-staff-reviewed');

    await page.goto(server.base + '/#/admin/profile');
    await page.locator('select[name=configuration]').waitFor();
    assert.deepEqual(await page.locator('select[name=configuration] option').evaluateAll((els) => els.map((e) => e.value)), ['a']);
    await capture('demo-settings');
    checks.push('settings-only-a');
    await page.locator('.topbar .menu-wrap > button').click();
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
    assert.equal((await login(state.demoAccount.username, state.demoAccount.password)).status(), 200);
    await page.locator('.sidebar').waitFor();
    checks.push('demo-logout-reload-reentry');
    await page.locator('.topbar .menu-wrap > button').click();
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('button', { name: '회원가입', exact: true }).waitFor();
    await page.getByRole('button', { name: '회원가입', exact: true }).click();
    await page.getByRole('heading', { name: '회원가입 · 한의원 설정', exact: true }).waitFor();
    assert.deepEqual(await page.locator('select[name=configuration] option').evaluateAll((els) => els.map((e) => e.value)), ['a']);
    await capture('signup');
    await page.getByRole('button', { name: '로그인으로 돌아가기', exact: true }).click();
    await page.getByRole('button', { name: '회원가입', exact: true }).click();
    for (const [name, value] of Object.entries({
      clinicName: '새봄한의원', name: '박성민', username: 'browser_clinic',
      password: 'Browser2026!', password2: 'Browser2026!',
    })) await page.locator(`input[name=${name}]`).fill(value);
    const signup = page.waitForResponse((r) => r.url().endsWith('/api/auth/register'));
    await page.getByRole('button', { name: '가입하고 시작하기', exact: true }).click();
    assert.equal((await signup).status(), 200);
    await page.locator('.sidebar').waitFor();
    await page.locator('.page-header').waitFor();
    assert.equal((await (await context.request.get(server.base + '/api/auth/status')).json()).demoMode, false);
    assert.equal((await (await context.request.get(server.base + '/api/board/posts')).json()).total, 0);
    await capture('signup-dashboard');
    checks.push('signup-isolated-starter-workflow');
    await page.reload();
    await page.locator('.sidebar').waitFor();
    await page.locator('.topbar .menu-wrap > button').click();
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
    assert.equal((await login('browser_clinic', 'Browser2026!')).status(), 200);
    await page.locator('.sidebar').waitFor();
    assert.equal((await (await context.request.get(server.base + '/api/admin/clinic')).json()).name, '새봄한의원');
    checks.push('signup-reload-logout-reentry');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.topbar .menu-wrap > button').click();
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
    assert.equal((await login(state.demoAccount.username, state.demoAccount.password)).status(), 200);
    await page.locator('.topbar-title').filter({ hasText: '데모' }).waitFor();
    await page.getByRole('button', { name: '메뉴 열기', exact: true }).click();
    await page.locator('.nav-item[href="#/board"]').click();
    await page.getByRole('heading', { name: '공지·인수인계', exact: true }).waitFor();
    checks.push('phone-login-and-navigation');
    assert.deepEqual(errors, []);
    console.log('BROWSER_QA_PASS ' + JSON.stringify({ checks, errors, screenshots: fs.readdirSync(out).filter((p) => p.endsWith('.png')).length }));
  } finally {
    await browser.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
