/*
 * 이 파일이 하는 일: 검토에서 누락됐던 같은 브라우저 전환·새 기기 계정 진입을 실제 화면에서 검증합니다.
 * 기존 서버 대신 임시 자료와 별도 브라우저 context만 사용합니다.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startInstance, Client } = require('../helpers');
const { launchBrowser, watchErrors } = require('./lib');

async function main() {
  const out = process.env.E2E_ARTIFACT_DIR;
  if (!out) throw new Error('E2E_ARTIFACT_DIR에 화면 근거 폴더를 지정하세요.');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(__dirname, '../../tmp/workspace-review-browser-'));
  const env = { DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a' };
  let server;
  let browser;
  const errors = [];
  const checks = [];
  async function login(page, username, password) {
    await page.locator('input[name=username]').fill(username);
    await page.locator('input[name=password]').fill(password);
    const response = page.waitForResponse((r) => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.locator('button[type=submit]').click();
    assert.equal((await response).status(), 200);
  }
  async function logout(page) {
    await page.locator('.topbar .menu-wrap > button').click();
    await page.getByRole('button', { name: '로그아웃', exact: true }).click();
    await page.getByRole('heading', { name: '로그인', exact: true }).waitFor();
  }
  async function api(context, method, url, data) {
    const status = await (await context.request.get(server.base + '/api/auth/status')).json();
    const response = await context.request.fetch(server.base + url, {
      method, data, headers: { 'x-csrf-token': status.csrfToken },
    });
    assert.ok(response.ok(), `${method} ${url}: ${response.status()}`);
    return response.json();
  }
  async function capture(page, state) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, state + '.png'), fullPage: true, animations: 'disabled' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  try {
    // Given: 기존 병원 자료와 새 가입 관문을 가진 임시 설치.
    server = await startInstance(dir, { ...env, DENTALAX_WORKSPACE_CHILD: 'true' });
    const root = new Client(server.base);
    await root.setupAdmin({ username: 'existing_browser', password: 'Existing2026!' });
    assert.equal((await root.post('/api/board/posts', { kind: 'notice', title: '기존 병원 전용 기록' })).status, 201);
    assert.equal((await server.stop()).code, 0);
    server = await startInstance(dir, env);
    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const pageErrors = watchErrors(page);
    await page.goto(server.base);
    const demo = (await (await context.request.get(server.base + '/api/auth/status')).json()).demoAccount;
    await login(page, demo.username, demo.password);
    await page.locator('.sidebar').waitFor();
    await logout(page);
    // When: 같은 브라우저에서 기존 계정으로 전환. Then: 새로고침 후에도 기존 병원 자료.
    await login(page, ' existing_browser ', 'Existing2026!');
    await page.locator('.sidebar').waitFor();
    await page.reload();
    await page.locator('.sidebar').waitFor();
    assert.equal((await (await context.request.get(server.base + '/api/auth/status')).json()).user.username, 'existing_browser');
    assert.equal((await (await context.request.get(server.base + '/api/board/posts')).json()).rows[0].title, '기존 병원 전용 기록');
    await capture(page, 'existing-after-demo-desktop');
    checks.push('H1-demo-logout-existing-reload-own-data');
    await logout(page);
    // Given: 공백을 붙인 가입 입력과 기존 관리 API로 발급한 직원.
    await page.getByRole('button', { name: '회원가입', exact: true }).click();
    for (const [name, value] of Object.entries({
      clinicName: '새 기기 시험 한의원', name: '시험 관리자', username: ' browser_review ',
      password: 'Browser2026!', password2: 'Browser2026!',
    })) await page.locator(`input[name=${name}]`).fill(value);
    const signup = page.waitForResponse((r) => r.url().endsWith('/api/auth/register'));
    await page.getByRole('button', { name: '가입하고 시작하기', exact: true }).click();
    assert.equal((await signup).status(), 200);
    await page.locator('.sidebar').waitFor();
    const own = await (await context.request.get(server.base + '/api/auth/status')).json();
    assert.equal(own.user.username, 'browser_review');
    await api(context, 'POST', '/api/board/posts', { kind: 'notice', title: '새 병원 전용 기록' });
    await api(context, 'POST', '/api/admin/users', {
      name: '새 직원', username: 'browser_staff', password: 'Temporary2026!', role: 'staff', jobTitle: '기타',
    });
    // When: 쿠키 없는 휴대폰 context에서 직원 첫 로그인과 비밀번호 변경.
    const staffContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const staffPage = await staffContext.newPage();
    staffPage.setDefaultTimeout(10000);
    const staffErrors = watchErrors(staffPage);
    await staffPage.goto(server.base);
    await login(staffPage, 'browser_staff', 'Temporary2026!');
    await staffPage.getByRole('heading', { name: '비밀번호 바꾸기', exact: true }).waitFor();
    await capture(staffPage, 'staff-first-password-phone');
    for (const [name, value] of Object.entries({ current: 'Temporary2026!', next: 'Changed2026!', next2: 'Changed2026!' })) {
      await staffPage.locator(`input[name=${name}]`).fill(value);
    }
    const changed = staffPage.waitForResponse((r) => r.url().endsWith('/api/auth/password'));
    await staffPage.getByRole('button', { name: '바꾸고 시작하기', exact: true }).click();
    assert.equal((await changed).status(), 200);
    await staffPage.locator('.sidebar').waitFor();
    await staffPage.reload();
    await staffPage.locator('.sidebar').waitFor();
    assert.equal((await (await staffContext.request.get(server.base + '/api/board/posts')).json()).rows[0].title, '새 병원 전용 기록');
    await capture(staffPage, 'staff-own-data-phone');
    checks.push('H2-fresh-phone-staff-password-change-reload-own-data');
    errors.push(...staffErrors);
    // When: 관리자 아이디 변경 후 쿠키 없는 새 context에서 공백을 붙여 로그인.
    await api(context, 'PATCH', '/api/admin/users/' + own.user.id, { username: 'browser_renamed' });
    const renamedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const renamedPage = await renamedContext.newPage();
    renamedPage.setDefaultTimeout(10000);
    const renamedErrors = watchErrors(renamedPage);
    await renamedPage.goto(server.base);
    await login(renamedPage, ' browser_renamed ', 'Browser2026!');
    await renamedPage.locator('.sidebar').waitFor();
    const current = await (await renamedContext.request.get(server.base + '/api/auth/status')).json();
    assert.equal(current.user.username, 'browser_renamed');
    assert.equal((await (await renamedContext.request.get(server.base + '/api/admin/clinic')).json()).name, '새 기기 시험 한의원');
    await capture(renamedPage, 'renamed-admin-fresh-desktop');
    checks.push('H2-renamed-admin-fresh-browser', 'M1-spaced-signup-and-fresh-spaced-login');
    errors.push(...pageErrors, ...renamedErrors);
    assert.deepEqual(errors, []);
    console.log('REVIEW_BROWSER_PASS ' + JSON.stringify({ checks, errors, screenshots: 4 }));
  } finally {
    if (browser) await browser.close();
    if (server) assert.equal((await server.stop()).code, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
