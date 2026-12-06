/*
 * 이 파일이 하는 일: 서버 실행 설정(포트, 데이터 폴더, 외부 접속 허용 여부 등)을 읽어 옵니다.
 *
 * 설정을 정하는 순서 (뒤에 오는 것이 이깁니다)
 *   1) 아래 DEFAULTS (기본값)
 *   2) 프로젝트 폴더의 config.json 파일 (없으면 건너뜀)
 *   3) 환경 변수 (DENTALAX_PORT 등) — 주로 테스트에서 사용
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');

const DEFAULTS = {
  port: 3800,
  // 0.0.0.0 = 이 PC의 모든 네트워크 카드에서 접속을 받음 (원내 다른 PC/태블릿 접속용)
  host: '0.0.0.0',
  // false = 원내(사설) 네트워크 주소에서 온 접속만 허용
  allowExternal: false,
  dataDir: path.join(ROOT, 'data'),
  // 브라우저 자동 열기 (start.bat에서 사용)
  openBrowser: true,
  configVersion: 1,
  industry: 'dental',
  configuration: 'a',
  aiAllowedOpenaiBaseUrls: [],
};

function loadConfig() {
  const cfg = { ...DEFAULTS };
  const file = path.join(ROOT, 'config.json');
  if (fs.existsSync(file)) {
    try {
      const fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
      Object.assign(cfg, fromFile);
    } catch (e) {
      throw new Error(`[설정] config.json 파일을 읽지 못했습니다: ${e.message}`);
    }
  }
  const env = process.env;
  if (env.DENTALAX_PORT) cfg.port = Number(env.DENTALAX_PORT);
  if (env.DENTALAX_HOST) cfg.host = env.DENTALAX_HOST;
  if (env.DENTALAX_DATA_DIR) cfg.dataDir = path.resolve(env.DENTALAX_DATA_DIR);
  if (env.DENTALAX_ALLOW_EXTERNAL) cfg.allowExternal = env.DENTALAX_ALLOW_EXTERNAL === 'true';
  if (env.DENTALAX_OPEN_BROWSER) cfg.openBrowser = env.DENTALAX_OPEN_BROWSER === 'true';
  if (env.DENTALAX_INDUSTRY !== undefined) cfg.industry = env.DENTALAX_INDUSTRY;
  if (env.DENTALAX_CONFIGURATION !== undefined) cfg.configuration = env.DENTALAX_CONFIGURATION;
  if (env.DENTALAX_CONFIG_VERSION !== undefined) cfg.configVersion = Number(env.DENTALAX_CONFIG_VERSION);
  // 식별자는 설정 복사로 공유하지 않고 각 데이터 폴더가 처음 만든 값을 계속 씁니다.
  if (Object.hasOwn(cfg, 'instanceId') || env.DENTALAX_INSTANCE_ID !== undefined) {
    throw new Error('[설정] instanceId는 지정할 수 없습니다. 병원마다 별도의 빈 dataDir로 시작하세요.');
  }
  try {
    require('./profile').validateProfile({ configVersion: cfg.configVersion, industry: cfg.industry, configuration: cfg.configuration });
  } catch (e) {
    throw new Error(`[설정] ${e.message}`);
  }
  // 데이터 폴더가 상대 경로로 적혀 있으면 프로젝트 폴더 기준으로 바꿈
  if (!path.isAbsolute(cfg.dataDir)) cfg.dataDir = path.join(ROOT, cfg.dataDir);
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const identityFile = path.join(cfg.dataDir, 'instance.json');
  if (!fs.existsSync(identityFile)) {
    try {
      fs.writeFileSync(identityFile, JSON.stringify({ instanceId: crypto.randomUUID() }) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8'));
  if (!identity || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(identity.instanceId)) {
    throw new Error('[설정] instance.json의 병원 식별자가 손상되었습니다. 기존 파일을 복구하세요.');
  }
  cfg.instanceId = identity.instanceId;
  return cfg;
}

let current = loadConfig();

module.exports = {
  ROOT,
  // DB에도 소유자를 남겨 DB만 다른 데이터 폴더에 옮긴 경우 시작 전에 거부합니다.
  initializeInstance() {
    const { setSetting } = require('./settings');
    const row = require('./db').get('SELECT value FROM settings WHERE key = ?', 'instanceIdentity');
    const owner = row ? JSON.parse(row.value) : null;
    if (row && owner?.instanceId !== current.instanceId) {
      throw new Error('[설정] DB와 데이터 폴더의 병원 식별자가 다릅니다. 일치하는 원래 폴더를 복구하세요.');
    }
    if (!row) setSetting('instanceIdentity', { instanceId: current.instanceId });
  },
  get config() {
    return current;
  },
  // 테스트에서 설정을 바꿔 다시 읽을 때 사용
  reloadConfig() {
    current = loadConfig();
    return current;
  },
};
