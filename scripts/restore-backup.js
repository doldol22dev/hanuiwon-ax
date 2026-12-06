/*
 * 이 파일이 하는 일: 서버 PC에서 HTTP 업로드 한도 없이 DB 백업을 복원합니다.
 * 파일 검증·이전·원본 복귀·세션 폐기는 웹과 같은 backup 엔진이 담당합니다.
 */
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { parseArgs } = require('node:util');

const HELP = `사용법:
  node scripts/restore-backup.js --file "<백업.db>" --confirm "<현재 병원 instanceId>"
  restore-backup.bat --file "<백업.db>" --confirm "<현재 병원 instanceId>"

먼저 서버 창을 닫으세요. 현재 설치의 config.json 및 DENTALAX_* 환경 설정을 사용합니다.
병원 식별자는 관리 > 백업에서 확인합니다. --confirm은 현재 DB 교체에 대한 명시 확인입니다.
옛 schema 이전을 허용할 때만 --migrate-older를 추가하세요.
식별자 없는 옛 백업은 출처 확인 후 --legacy-confirmation "<현재 병원 instanceId>"도 필요합니다.
다른 병원 또는 미래 schema는 확인 옵션으로 우회할 수 없습니다.
DB만 복원하며 config.json, instance.json, 로컬 암호화 열쇠를 복사하거나 재발급하지 않습니다.
다른 PC로 옮길 때는 서버를 끈 뒤 원래 설정과 data 폴더 전체를 별도로 보존하세요.
성공 시 JSON ok:true와 복원 전 백업 이름을 출력하고 종료 0, 실패는 stderr와 종료 1입니다.
완료 후 서버를 다시 켜고 재로그인하여 첨부·설정·검색과 관리 > AI의 키 읽기 상태를 확인하세요.
`;

function argumentsFor(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv, allowPositionals: false, strict: true,
      options: {
        help: { type: 'boolean' },
        file: { type: 'string' },
        confirm: { type: 'string' },
        'migrate-older': { type: 'boolean' },
        'legacy-confirmation': { type: 'string' },
      },
    }));
  } catch (error) {
    error.message = '복원 옵션이 올바르지 않습니다. --help에서 옵션 이름과 필요한 값을 확인하세요.';
    throw error;
  }
  const names = argv.filter((arg) => arg.startsWith('--')).map((arg) => arg.split('=')[0]);
  if (new Set(names).size !== names.length) throw new Error('같은 옵션을 두 번 지정할 수 없습니다.');
  if (values.help) {
    if (argv.length !== 1) throw new Error('--help는 다른 옵션과 함께 쓸 수 없습니다.');
    return values;
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!values.file || !uuid.test(values.confirm || '') ||
      (values['legacy-confirmation'] !== undefined && !uuid.test(values['legacy-confirmation']))) {
    throw new Error('백업 경로 --file과 현재 병원 식별자 --confirm이 필요합니다. --help를 확인하세요.');
  }
  return values;
}

async function main() {
  const args = argumentsFor(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  const cfg = require('../server/core/config').config;
  if (args.confirm !== cfg.instanceId) throw new Error('현재 병원 식별자 확인이 일치하지 않습니다.');
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) throw new Error('설정의 서버 포트가 올바르지 않습니다.');
  const target = path.join(cfg.dataDir, 'dentalax.db');
  const source = fs.realpathSync(path.resolve(args.file));
  if (!fs.statSync(source).isFile() || source === fs.realpathSync(target)) throw new Error('현재 DB와 다른 백업 파일을 지정하세요.');
  if (['-wal', '-shm', '-journal'].some((suffix) => fs.existsSync(source + suffix))) {
    const error = new Error('백업 옆에 사용 중인 DB의 임시 파일이 있습니다. 서버에서 만든 완전한 백업 파일을 지정하세요.');
    error.code = 'BACKUP_IN_USE';
    throw error;
  }
  const guard = net.createServer();
  try {
    // 서버가 사용 중이면 DB를 열기 전에 거부하고, 복원 중 같은 포트의 재시작도 막습니다.
    await new Promise((resolve, reject) => {
      guard.once('error', (error) => {
        if (error.code === 'EADDRINUSE') {
          error.message = '서버 포트가 사용 중입니다. 서버를 완전히 종료한 뒤 다시 실행하세요.';
          error.code = 'SERVER_RUNNING';
        }
        reject(error);
      });
      guard.listen({ host: cfg.host, port: cfg.port, exclusive: true }, resolve);
    });
    const { DatabaseSync } = require('node:sqlite');
    const current = new DatabaseSync(target, { readOnly: true });
    try {
      const row = current.prepare('SELECT value FROM settings WHERE key = ?').get('instanceIdentity');
      if (!row || JSON.parse(row.value)?.instanceId !== cfg.instanceId) throw new Error('현재 DB와 데이터 폴더의 병원 식별자가 다릅니다.');
    } finally {
      current.close();
    }
    const backup = require('../server/core/backup');
    const app = require('../server/app');
    const options = {
      migrateOlder: args['migrate-older'] === true,
      legacyConfirmation: args['legacy-confirmation'],
    };
    // 잘못된 후보는 대상 DB 초기화/이전보다 먼저 같은 엔진으로 거부합니다.
    backup.validateDbFile(source, options);
    app.init(target);
    const result = backup.restoreFromFile(source, options);
    console.log(JSON.stringify({ ok: true, ...result, instanceId: cfg.instanceId, reloginRequired: true }));
  } finally {
    require('../server/core/db').close();
    if (guard.listening) await new Promise((resolve) => guard.close(resolve));
  }
}

main().catch((error) => {
  let message = error.message;
  if (error.code === 'ENOENT') message = '백업 또는 현재 DB 파일을 찾을 수 없습니다. 경로와 설치의 데이터 폴더를 확인하세요.';
  if (error.code === 'EACCES' || error.code === 'EPERM') message = '파일 또는 서버 포트에 접근할 권한이 없습니다. 서버 PC의 파일 권한을 확인하세요.';
  if (!/[가-힣]/.test(message)) message = '복원을 완료하지 못했습니다. 오류 코드와 서버 설정을 확인하세요.';
  console.error(JSON.stringify({ ok: false, code: error.code || 'RESTORE_FAILED', status: error.status || null, message, ...error.extra }));
  process.exitCode = 1;
});
