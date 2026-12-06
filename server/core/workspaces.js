/*
 * 이 파일이 하는 일: 한의원 가입·데모를 기존 병원과 다른 DB·세션·프로세스로 분리합니다.
 * 선택 쿠키는 자료 위치만 고릅니다. 실제 접근은 각 앱의 기존 인증·CSRF 검사로 결정합니다.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { fork } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const auth = require('./auth');
const cfg = require('./config');
const security = require('./security');
const { HttpError, badRequest } = require('./errors');
const { v } = require('./validate');

// 누구에게나 공개하는 시연용 접근이며 실제 병원 계정에는 절대 적용하지 않습니다.
const DEMO = { username: 'hanui_demo', password: 'HanuiDemo2026!' };
const profile = { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} };
const registration = v.object({
  clinicName: v.string({ min: 1, max: 60, label: '병원 이름' }),
  name: v.string({ min: 1, max: 30, label: '관리자 이름' }),
  username: v.string({ min: 3, max: 30, pattern: /^[a-zA-Z0-9._-]+$/, label: '아이디' }),
  password: v.string({ min: 8, max: 128, trim: false, label: '비밀번호' }),
});
const workers = new Map();
const starting = new Map();
const root = () => path.join(cfg.config.dataDir, 'workspaces');
const keyFor = (username) => crypto.createHash('sha256').update(username).digest('hex');
const cookieName = () => `dx_workspace_${cfg.config.instanceId.replace(/-/g, '')}`;
const exists = (key) => fs.existsSync(path.join(root(), key, 'registered'));

/** 원래 계정 DB만 읽으므로 직원 발급·아이디 변경·복원 뒤에도 별도 색인이 낡지 않습니다. */
function locationsFor(username) {
  const locations = [];
  if (require('./db').get('SELECT id FROM users WHERE username = ?', username)) locations.push(null);
  if (!fs.existsSync(root())) return locations;
  for (const entry of fs.readdirSync(root(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name) || !exists(entry.name)) continue;
    const db = new DatabaseSync(path.join(root(), entry.name, 'dentalax.db'), { readOnly: true });
    try {
      if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) locations.push(entry.name);
    } finally { db.close(); }
  }
  return locations;
}

async function worker(key) {
  if (workers.has(key)) return workers.get(key);
  if (starting.has(key)) return starting.get(key);
  const ready = new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'workspace-child.js'), [], {
      env: { ...process.env, DENTALAX_DATA_DIR: path.join(root(), key),
        DENTALAX_WORKSPACE_CHILD: 'true', DENTALAX_INDUSTRY: 'hanuiwon', DENTALAX_CONFIGURATION: 'a',
        DENTALAX_PUBLIC_DEMO: String(key === keyFor(DEMO.username)),
        DENTALAX_OPEN_BROWSER: 'false' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new HttpError(503, '독립 작업 공간을 준비하지 못했습니다.'));
    }, 15000);
    child.once('message', ({ port }) => {
      clearTimeout(timer);
      const entry = { child, port };
      workers.set(key, entry);
      resolve(entry);
    });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', () => {
      clearTimeout(timer);
      workers.delete(key);
      reject(new HttpError(503, '독립 작업 공간이 종료됐습니다. 다시 로그인해 주세요.'));
    });
  });
  starting.set(key, ready);
  try { return await ready; } finally { starting.delete(key); }
}

/** 기존 앱의 HTTP 계약을 그대로 사용하며 원래 Host·Origin과 세션 쿠키를 보존합니다. */
async function request(key, req, url = req.originalUrl, body = req.body) {
  const { port } = await worker(key);
  return new Promise((resolve, reject) => {
    const headers = { ...req.headers };
    delete headers.connection;
    delete headers['transfer-encoding'];
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const upstream = http.request({ host: '127.0.0.1', port, path: url, method: req.method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    upstream.on('error', reject);
    upstream.setTimeout(30000, () => upstream.destroy(new HttpError(504, '작업 공간의 응답이 늦어지고 있습니다.')));
    if (payload) upstream.end(payload);
    else req.pipe(upstream);
  });
}

function select(res, key) {
  res.append('Set-Cookie', `${cookieName()}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=57600`);
}
function send(res, result) {
  for (const [name, value] of Object.entries(result.headers)) {
    if (!['connection', 'transfer-encoding', 'content-length'].includes(name)) {
      if (name === 'set-cookie') for (const cookie of value) res.append('Set-Cookie', cookie);
      else res.setHeader(name, value);
    }
  }
  res.status(result.status).send(result.body);
}

async function provision(key, req, data) {
  const result = await request(key, req, '/api/auth/setup', { ...data, profile });
  if (result.status === 200) fs.writeFileSync(path.join(root(), key, 'registered'), '', { mode: 0o600 });
  return result;
}

function middleware() {
  return async (req, res, next) => {
    try {
      // 원본 치과판·시험 인스턴스의 첫 설정 계약은 바꾸지 않습니다.
      if (cfg.config.industry !== 'hanuiwon' || process.env.DENTALAX_WORKSPACE_CHILD === 'true') return next();
      const route = req.path;
      const isRegister = req.method === 'POST' && route === '/auth/register';
      const isLogin = req.method === 'POST' && route === '/auth/login';
      if (isRegister || isLogin) {
        security.csrfProtect(req, res, (error) => { if (error) throw error; });
        require('./auth').loadSession(req, res, (error) => { if (error) throw error; });
        security.csrfProtect(req, res, (error) => { if (error) throw error; });
        if (!security.hit(`workspace:${req.socket.remoteAddress}`, 30, 15 * 60000)) {
          throw new HttpError(429, '로그인·가입 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.');
        }
        const data = isRegister ? registration.parse(req.body) : auth.loginSchema.parse(req.body);
        req.body = data;
        const { username } = data;
        const key = keyFor(username);
        if (isLogin && username === DEMO.username) {
          if (!exists(key)) {
            if (data.password !== DEMO.password) throw new HttpError(401, '아이디 또는 비밀번호가 올바르지 않습니다.');
            const result = await provision(key, req, { ...DEMO, clinicName: '하늘한의원', name: '이정훈', demo: true });
            if (result.status !== 200) return send(res, result);
          }
          const result = await request(key, req);
          if (result.status === 200) select(res, key);
          return send(res, result);
        }
        const locations = locationsFor(username);
        if (isRegister) {
          const rule = require('./auth').checkPasswordRule(data.password);
          if (rule) throw badRequest(rule);
          if (username === DEMO.username || exists(key) || locations.length) {
            throw new HttpError(409, '이미 사용 중인 아이디입니다.');
          }
          // 중복 가입은 기존 setup의 원자적 사용자 0명 검사도 함께 적용합니다.
          const result = await provision(key, req, { ...data, demo: false });
          if (result.status === 200) select(res, key);
          return send(res, result);
        }
        const selected = auth.parseCookies(req.headers.cookie)[cookieName()];
        if (locations.length > 1 && !locations.includes(selected)) {
          throw new HttpError(409, '여러 한의원에서 사용하는 아이디입니다. 기존에 선택한 병원에서 로그인하거나 관리자에게 중복되지 않는 아이디를 요청해 주세요.');
        }
        const target = locations.length === 1 ? locations[0] : locations.includes(selected) ? selected : null;
        if (target) {
          const result = await request(target, req);
          if (result.status === 200) select(res, target);
          return send(res, result);
        }
        if (locations.length) {
          // 기존 병원 로그인 시도는 성공·실패 모두 공간 선택을 해제합니다. 인증은 기존 라우트가 수행합니다.
          res.append('Set-Cookie', `${cookieName()}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
        }
        return next();
      }
      const cookies = require('./auth').parseCookies(req.headers.cookie);
      const key = cookies[cookieName()];
      if (key && /^[a-f0-9]{64}$/.test(key) && exists(key)) {
        const result = await request(key, req);
        if (route === '/auth/status' && result.status === 200) {
          const data = JSON.parse(result.body);
          result.body = Buffer.from(JSON.stringify({ ...data, signupAvailable: true,
            demoMode: key === keyFor(DEMO.username), demoAccount: DEMO }));
        }
        return send(res, result);
      }
      // 공개 첫 설정으로 기존 병원 관리자를 차지하는 대신 독립 가입만 허용합니다.
      if (req.method === 'POST' && route === '/auth/setup') {
        throw new HttpError(403, '회원가입으로 별도의 한의원 공간을 만들어 주세요.');
      }
      next();
    } catch (error) { next(error); }
  };
}

async function close() {
  await Promise.all([...workers.values()].map(({ child }) => new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
  })));
}
module.exports = { middleware, close, DEMO };
