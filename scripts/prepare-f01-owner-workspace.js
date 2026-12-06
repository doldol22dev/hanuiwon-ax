/*
 * 이 파일이 하는 일: 총괄이 승인된 반영 단계에서만 실행하는 F01 전용 시험 병원 생성 도구입니다.
 * 기존 병원은 읽기만 하며 새 공간에서 기존 첫 설정·데모 시드를 사용합니다.
 * 계정은 지정한 새 권한 600 파일에만 쓰고 화면·로그에는 출력하지 않습니다.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { parseArgs } = require('node:util');

async function main() {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string' }, 'credentials-file': { type: 'string' },
  } });
  const dataDir = values['data-dir'];
  const credentialsFile = values['credentials-file'];
  if (!dataDir || !credentialsFile || !path.isAbsolute(dataDir) || !path.isAbsolute(credentialsFile)) {
    throw new Error('절대 경로 --data-dir 및 --credentials-file이 필요합니다.');
  }
  const base = fs.realpathSync(dataDir);
  if (!fs.statSync(path.join(base, 'dentalax.db')).isFile() ||
      !fs.statSync(path.join(base, 'instance.json')).isFile()) {
    throw new Error('기존 진입 서버의 초기화된 자료 폴더를 지정하세요.');
  }
  const credentialParent = fs.realpathSync(path.dirname(credentialsFile));
  const output = path.join(credentialParent, path.basename(credentialsFile));
  if (output.startsWith(base + path.sep)) throw new Error('계정 파일은 자료 폴더 밖에 보관하세요.');
  if (fs.existsSync(output)) throw new Error('계정 파일이 이미 있습니다. 중복 생성을 중단합니다.');

  const username = 'hanui_owner_' + crypto.randomBytes(8).toString('hex');
  const password = 'Owner1!' + crypto.randomBytes(24).toString('base64url');
  const key = crypto.createHash('sha256').update(username).digest('hex');
  const workspaceDir = path.join(base, 'workspaces', key);
  // 파일·공간 모두 배타적으로 생성하므로 재실행이 기존 계정이나 자료를 덮어쓰지 않습니다.
  fs.writeFileSync(output, JSON.stringify({ username, password, workspaceDir }) + '\n', { flag: 'wx', mode: 0o600 });
  fs.mkdirSync(path.dirname(workspaceDir), { recursive: true });
  fs.mkdirSync(workspaceDir, { mode: 0o700 });
  process.env.DENTALAX_DATA_DIR = workspaceDir;
  process.env.DENTALAX_WORKSPACE_CHILD = 'true';
  process.env.DENTALAX_PUBLIC_DEMO = 'false';
  process.env.DENTALAX_INDUSTRY = 'hanuiwon';
  process.env.DENTALAX_CONFIGURATION = 'a';
  process.env.DENTALAX_OPEN_BROWSER = 'false';
  const { init, createApp } = require('../server/app');
  init();
  const server = createApp().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clinicName: '하늘한의원 시험 병원', name: '시험 관리자', username, password,
        demo: true, profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) throw new Error('새 공간의 첫 설정에 실패했습니다. 등록 표식 없이 보존합니다.');
    await response.arrayBuffer();
    const ai = require('../server/ai/service');
    const settings = ai.getAiSettings();
    if (settings.budgetAction !== 'block' || settings.monthlyBudgetKrw <= 0) {
      throw new Error('월 예산 차단 기본값을 확인하지 못했습니다.');
    }
    // 설정 과정의 임시 세션은 운영 로그인에 쓰지 않습니다.
    require('../server/core/db').run('DELETE FROM sessions');
    fs.writeFileSync(path.join(workspaceDir, 'registered'), '', { flag: 'wx', mode: 0o600 });
    console.log('F01_OWNER_WORKSPACE_READY');
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    require('../server/core/db').close();
  }
}

// 예외에 HTTP 본문이나 계정값을 섞지 않고 실패 여부만 알립니다.
main().catch(() => {
  console.error('F01_OWNER_WORKSPACE_FAILED: 인자·파일 경로와 registered 표식을 확인하세요. 기존 파일을 덮어쓰거나 자동 재시도하지 않습니다.');
  process.exitCode = 1;
});
