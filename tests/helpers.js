/*
 * 이 파일이 하는 일: 자동 테스트에서 공통으로 쓰는 도우미입니다.
 *
 *  - startServer(): 임시 폴더에 새 DB를 만들고 서버를 빈 포트로 띄웁니다. (실제 data 폴더는 건드리지 않음)
 *  - Client: 쿠키(로그인 상태)와 CSRF 토큰을 기억하는 간단한 브라우저 흉내
 *  - setupAdmin(): 첫 설정(관리자 계정 만들기)까지 한 번에
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

/** 전역 DB를 공유하지 않는 실제 Node 프로세스. 준비 메시지와 종료 이벤트를 기다립니다. */
async function startInstance(dataDir, env = {}) {
  const root = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
    const { init, createApp } = require('./server/app');
    init();
    const server = createApp().listen(0, '127.0.0.1', () => {
      process.send({ port: server.address().port });
    });
    process.on('SIGTERM', () => server.close(() => {
      require('./server/core/db').close();
      process.exit(0);
    }));
  `], {
    cwd: root,
    env: { ...process.env, DENTALAX_DATA_DIR: dataDir, DENTALAX_OPEN_BROWSER: 'false', ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const exited = once(child, 'exit');
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('인스턴스 준비 시간 초과: ' + log)), 15000);
    child.once('message', (m) => { clearTimeout(timer); resolve(m); });
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    exited.then(([code, signal]) => { clearTimeout(timer); reject(new Error(`준비 전 종료 ${code}/${signal}: ${log}`)); });
  }).catch(async (e) => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    throw e;
  });
  console.log('INSTANCE_READY ' + JSON.stringify({ pid: child.pid, port: ready.port, dataDir }));
  return {
    base: `http://127.0.0.1:${ready.port}`, dataDir, pid: child.pid, log: () => log,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const [code, signal] = await Promise.race([
        exited,
        new Promise((_, reject) => {
          const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('인스턴스 종료 시간 초과')); }, 10000);
          timer.unref();
          exited.finally(() => clearTimeout(timer));
        }),
      ]);
      const receipt = { pid: child.pid, code, signal };
      console.log('INSTANCE_EXIT ' + JSON.stringify(receipt));
      return receipt;
    },
  };
}

async function startServer({ demo = false, profile } = {}) {
  const evidenceRoot = path.resolve(__dirname, '../.omo/evidence/hanuiwon-a-20261019/run/p5-g');
  fs.mkdirSync(evidenceRoot, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(evidenceRoot, 'test-data-'));
  process.env.DENTALAX_DATA_DIR = dataDir;
  process.env.DENTALAX_OPEN_BROWSER = 'false';
  const cfg = require('../server/core/config');
  cfg.reloadConfig();
  require('../server/core/secrets').resetMasterKeyCache();
  require('../server/core/security').resetRateLimits();
  const { init, createApp } = require('../server/app');
  init(path.join(dataDir, 'dentalax.db'));
  // 모듈 시험은 단일 병원 앱을 직접 검사합니다. 가입 관문은 실제 프로세스 시험에서 검사합니다.
  const app = createApp({ workspaceEntry: false });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ctx = {
    base,
    dataDir,
    server,
    async close() {
      await new Promise((r) => server.close(r));
      require('../server/core/db').close();
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* 윈도우에서 파일 잠금이 남아 있으면 무시 */
      }
    },
  };
  if (demo) {
    const admin = new Client(base);
    try {
      await admin.setupAdmin({ demo: true, profile });
      ctx.admin = admin;
    } catch (e) {
      await ctx.close();
      throw e;
    }
  }
  return ctx;
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
    this.csrf = null;
  }

  async req(method, url, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.cookie) headers.cookie = this.cookie;
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    let payload;
    if (body instanceof Buffer) {
      payload = body;
      headers['content-type'] = headers['content-type'] || 'application/octet-stream';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(this.base + url, { method, headers, body: payload, redirect: 'manual' });
    // 만료된 세션 삭제와 새 세션 발급이 함께 오면 브라우저처럼 마지막 값을 사용합니다.
    for (const setCookie of res.headers.getSetCookie()) {
      const m = setCookie.match(/(dx_session_[a-f0-9]{32})=([^;]*)/);
      if (m) this.cookie = m[2] ? `${m[1]}=${m[2]}` : '';
    }
    const ct = res.headers.get('content-type') || '';
    let data;
    if (ct.includes('application/json')) data = await res.json();
    else if (ct.includes('text/') ) data = await res.text();
    else data = Buffer.from(await res.arrayBuffer());
    if (data && data.csrfToken) this.csrf = data.csrfToken;
    return { status: res.status, data, headers: res.headers };
  }

  get(url) {
    return this.req('GET', url);
  }
  post(url, body = {}) {
    return this.req('POST', url, body);
  }
  put(url, body = {}) {
    return this.req('PUT', url, body);
  }
  patch(url, body = {}) {
    return this.req('PATCH', url, body);
  }
  del(url) {
    return this.req('DELETE', url);
  }

  async setupAdmin({ demo = false, username = 'admin', password = 'Admin1234!', profile } = {}) {
    const r = await this.post('/api/auth/setup', { clinicName: '테스트치과', name: '김원장', username, password, demo, profile });
    if (r.status !== 200) throw new Error('setup failed: ' + JSON.stringify(r.data));
    return r;
  }

  async login(username, password) {
    return this.post('/api/auth/login', { username, password });
  }
}

/** 관리자 클라이언트로 역할별 사용자를 만들고 로그인한 클라이언트를 돌려줌 (비밀번호 변경까지 완료) */
async function makeUser(admin, { name, role, username, jobTitle = '치과위생사' }) {
  const temp = 'Temp1234!';
  const r = await admin.post('/api/admin/users', { name, role, username, password: temp, jobTitle });
  if (r.status !== 201) throw new Error('makeUser failed: ' + JSON.stringify(r.data));
  const c = new Client(admin.base);
  const l = await c.login(username, temp);
  if (l.status !== 200) throw new Error('login failed: ' + JSON.stringify(l.data));
  const p = await c.post('/api/auth/password', { current: temp, next: 'Newpass123!' });
  if (p.status !== 200) throw new Error('pw change failed: ' + JSON.stringify(p.data));
  return { client: c, id: r.data.id };
}

module.exports = { startServer, startInstance, Client, makeUser };
