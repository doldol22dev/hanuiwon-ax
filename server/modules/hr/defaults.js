/* 이 파일이 하는 일: 최초 설치 전 HR 기본행 전체를 비교하고 미사용 교육만 업종에 맞춥니다. */
const { all, get, run, tx } = require('../../core/db');
const time = require('../../core/time');

const resetTables = [
  'training_evidence_files', 'training_evidence_targets', 'training_evidence_cards',
  'onboarding_checks', 'onboarding_run_items', 'onboarding_runs',
  'onboarding_template_items', 'onboarding_templates', 'training_records',
  'leave_grants', 'leave_requests', 'schedule_entries',
];

function captureInitialDefaults() {
  return {
    shifts: all('SELECT * FROM shift_types ORDER BY id'),
    holidays: all('SELECT * FROM holidays ORDER BY id'),
    trainings: all('SELECT * FROM trainings ORDER BY id'),
  };
}

/** G가 관리자 INSERT 전 setup transaction에서 호출합니다. 불일치는 무쓰기입니다. */
function prepareInitialDefaults({ profile, snapshot }) {
  return tx(() => {
    const current = captureInitialDefaults();
    if (!snapshot || JSON.stringify(current) !== JSON.stringify(snapshot) ||
        get('SELECT COUNT(*) AS n FROM users').n ||
        resetTables.some((table) => get(`SELECT COUNT(*) AS n FROM ${table}`).n)) {
      return { prepared: false, trainingIds: [] };
    }
    if (profile.industry === 'hanuiwon') {
      run('DELETE FROM trainings');
      const at = time.nowIso();
      run(`INSERT INTO trainings(name,category,cycle_months,needs_check,required_for,description,legal_note,active,sort,created_at,updated_at)
        VALUES(?,?,NULL,1,?,?,NULL,1,0,?,?)`,
      '교육 대상·주기 확인', '기타', '한의사,간호조무사', '해당 교육과 대상·주기는 병원에서 확인', at, at);
    }
    return { prepared: true, trainingIds: all('SELECT id FROM trainings ORDER BY id').map((r) => r.id) };
  });
}

module.exports = { captureInitialDefaults, prepareInitialDefaults, resetTables };
