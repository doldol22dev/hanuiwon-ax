/*
 * 이 파일이 하는 일: 승인된 반영 단계에서 중지한 병원 자료 사본에 직원·교육 증빙 예시만 보탭니다.
 * 전체 데모 재초기화는 하지 않으며 기존 직원 양식·증빙 카드는 덮어쓰지 않습니다.
 * 사용: node scripts/prepare-fix2-examples.js --data-dir <절대경로> --expected-owner <아이디> --apply
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

function prepareExamples(expectedOwner) {
  const { all, get, tx } = require('../server/core/db');
  const { getProfile } = require('../server/core/profile');
  const profile = getProfile();
  if (profile.industry !== 'hanuiwon') throw new Error('한의원 자료에서만 예시를 준비할 수 있습니다.');
  const owner = get("SELECT id FROM users WHERE username=? AND role='admin' AND status='active'", expectedOwner);
  if (!owner) throw new Error('지정한 대표원장 아이디의 병원인지 확인하지 못했습니다.');
  // 기존 시연 명부의 순서는 server/seed.js의 DEMO_STAFF와 같습니다.
  const demo = all('SELECT id FROM users WHERE is_demo=1 ORDER BY id');
  if (demo.length !== 6) throw new Error('기존 시연 직원 6명을 확인하지 못했습니다. 자료를 덮어쓰지 않습니다.');
  const users = { admin: owner.id };
  ['manager', 'hyg1', 'hyg2', 'hyg3', 'nurse', 'desk'].forEach((key, index) => { users[key] = demo[index].id; });
  return tx(() => {
    const profiles = require('../server/modules/hr/staff').seedProfiles({ users, profile });
    const evidence = require('../server/modules/hr/evidence').seedEvidence({
      users, profile, today: require('../server/core/time').today(),
    });
    return { profileCount: profiles.userIds.length, cardCount: evidence.cardIds.length };
  });
}

function main() {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string' }, 'expected-owner': { type: 'string' }, apply: { type: 'boolean' },
  } });
  if (!values.apply || !values['expected-owner'] || !values['data-dir'] || !path.isAbsolute(values['data-dir'])) {
    throw new Error('--data-dir 절대경로, --expected-owner 아이디, --apply가 필요합니다. 중지한 사본에만 실행하세요.');
  }
  const dir = fs.realpathSync(values['data-dir']);
  if (!fs.statSync(path.join(dir, 'dentalax.db')).isFile()) throw new Error('기존 병원 DB가 없습니다.');
  process.env.DENTALAX_DATA_DIR = dir;
  process.env.DENTALAX_OPEN_BROWSER = 'false';
  process.env.DENTALAX_WORKSPACE_CHILD = 'true';
  process.env.DENTALAX_PUBLIC_DEMO = 'false';
  process.env.DENTALAX_INDUSTRY = 'hanuiwon';
  process.env.DENTALAX_CONFIGURATION = 'a';
  try {
    require('../server/app').init();
    console.log('FIX2_EXAMPLES_READY ' + JSON.stringify(prepareExamples(values['expected-owner'])));
  } finally {
    require('../server/core/db').close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepareExamples };
