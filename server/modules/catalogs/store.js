/* 이 파일이 하는 일: 업무 분류의 고정 ID, 편집한 이름, 보관 상태와 과거 값을 구분합니다. */
const { randomUUID } = require('node:crypto');
const { all, get, run, tx } = require('../../core/db');
const { badRequest, notFound, HttpError } = require('../../core/errors');

// AI 모듈을 불러오지 않는 불변 호환 목록입니다. 현재 선택지는 아래 DB에서만 읽습니다.
const LEGACY = Object.freeze(Object.fromEntries(Object.entries({
  'comms.script': ['진료시간', '주차·오시는 길', '예약 변경·취소', '비용 일반 문의', '보험 일반 안내', '불만 응대', '기타'],
  'comms.message': ['예약 안내', '휴진 안내', '진료 후 일반 안내', '보험·서류 안내', '기타'],
  'inventory.item': ['소모품', '재료', '약품', '기구', '사무·위생', '기타'],
  'inventory.vendor': ['재료상', '기공소', '장비업체', '소모품', '기타'],
  'documents.kind': ['공문', '안내문', '내부 규정', '업무 매뉴얼', '교육 자료', '채용 공고', '기타'],
  'documents.file': ['서식', '계약서', '교육 자료', '매뉴얼', '기타'],
  'hr.training': ['법정 의무', '직무', '기타'],
  'staff.jobtitle': ['원장', '실장', '치과위생사', '간호조무사', '치과기공사', '코디네이터', '기타', '한의사'],
  'facility.equipment': ['유니트체어', '멸균기', '방사선 장비', '컴프레서', '석션', '핸드피스', '구강스캐너', '기타'],
  'facility.compliance': ['방사선', '감염관리', '소방·안전', '개인정보', '의료폐기물', '노무·교육', '면허·신고', '시설', '기타'],
  'assistant.document': ['업무 매뉴얼', '내부 규정', '감염관리', '장비 사용법', '응대 안내', '인사·복무', '기타'],
}).map(([scope, ids]) => [scope, Object.freeze(ids)])));
const SCOPE_FEATURES = Object.freeze({
  'comms.script': 'comms', 'comms.message': 'comms',
  'inventory.item': 'inventory', 'inventory.vendor': 'inventory',
  'documents.kind': 'documents', 'documents.file': 'documents',
  'hr.training': 'hr', 'staff.jobtitle': 'admin',
  'facility.equipment': 'facility.equipment', 'facility.compliance': 'facility.compliance',
  'assistant.document': 'assistant', 'expenses.category': 'expenses',
});
const SCOPES = Object.freeze(Object.keys(SCOPE_FEATURES));
const DOCUMENT_ICONS = Object.freeze({
  공문: 'building-2', 안내문: 'megaphone', '내부 규정': 'shield-check',
  '업무 매뉴얼': 'book-open', '교육 자료': 'graduation-cap', '채용 공고': 'user-plus', 기타: 'file-text',
});
function assertScope(scope) {
  if (!Object.hasOwn(SCOPE_FEATURES, scope)) throw notFound('분류 목록');
}
function rows(scope) {
  assertScope(scope);
  return scope === 'expenses.category'
    ? all('SELECT id,name,sort,active FROM expense_categories ORDER BY sort,id')
    : all('SELECT id,name,sort,active,icon,writing_format FROM catalog_entries WHERE scope = ? ORDER BY sort,id', scope);
}
function descriptor(scope, row) {
  const hanuiwonVendor = scope === 'inventory.vendor' && row.name === row.id &&
    require('../../core/profile').getProfile().industry === 'hanuiwon';
  const name = hanuiwonVendor ? ({ 재료상: '한의용품', 기공소: '기존 외주업체' }[row.id] || row.name) : row.name;
  return { scope, id: row.id, semanticKey: LEGACY[scope]?.includes(row.id) ? row.id : null,
    name, sort: row.sort, active: !!row.active, known: true,
    ...(scope === 'documents.kind' ? {
      icon: row.icon || DOCUMENT_ICONS[row.id] || DOCUMENT_ICONS.기타,
      writingFormat: row.writing_format || (LEGACY[scope].includes(row.id) ? row.id : '기타'),
    } : {}) };
}
function list(scope, { includeArchived = false } = {}) {
  return rows(scope).filter((r) => includeArchived || r.active).map((r) => descriptor(scope, r));
}
function describe(scope, id) {
  const row = rows(scope).find((r) => String(r.id) === String(id));
  return row ? descriptor(scope, row) : { scope, id, name: id, semanticKey: null, active: false, known: false };
}
function resolve(scope, { id, name } = {}, { mode = 'write', currentId } = {}) {
  assertScope(scope);
  if (!['write', 'filter'].includes(mode)) throw badRequest('분류 확인 방식이 올바르지 않습니다.');
  let chosen = id;
  if (chosen === undefined || chosen === null || chosen === '') {
    if (typeof name !== 'string' || !name.trim()) throw badRequest('분류를 선택해 주세요.');
    const input = name.trim();
    const normalize = (s) => s.replace(/[·/\s]/g, '');
    const matches = rows(scope).filter((r) => descriptor(scope, r).name === input || String(r.id) === input ||
      (scope.startsWith('inventory.') && LEGACY[scope].includes(r.id) && normalize(r.id) === normalize(input)));
    if (matches.length !== 1) throw badRequest('분류 이름을 하나로 확인할 수 없습니다.');
    chosen = matches[0].id;
  }
  if (scope === 'expenses.category') {
    if (!/^[1-9]\d*$/.test(String(chosen)) || !Number.isSafeInteger(Number(chosen))) throw badRequest('분류 번호가 올바르지 않습니다.');
    chosen = Number(chosen);
  } else if (typeof chosen !== 'string' || !chosen || chosen.length > 200) {
    throw badRequest('분류 ID가 올바르지 않습니다.');
  }
  const d = describe(scope, chosen);
  if (mode === 'filter') return d.id;
  if (d.active || (currentId !== undefined && String(currentId) === String(chosen))) return d.id;
  throw badRequest('보관되었거나 알 수 없는 분류입니다. 사용 중인 분류를 선택해 주세요.');
}
function validate(scope, data, partial = false) {
  assertScope(scope);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw badRequest('분류 내용을 입력해 주세요.');
  if (Object.keys(data).some((k) => !['name', 'sort', ...(partial ? ['active'] : []),
    ...(scope === 'documents.kind' ? ['icon', 'writingFormat'] : [])].includes(k))) throw badRequest('바꿀 수 없는 분류 항목입니다.');
  const out = {};
  if (!partial || Object.hasOwn(data, 'name')) {
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 30) throw badRequest('분류 이름은 1~30자로 입력해 주세요.');
    out.name = data.name.trim();
  }
  if (Object.hasOwn(data, 'sort')) {
    if (!Number.isInteger(data.sort) || data.sort < 0 || data.sort > 999) throw badRequest('순서는 0~999 정수로 입력해 주세요.');
    out.sort = data.sort;
  }
  if (Object.hasOwn(data, 'active')) {
    if (typeof data.active !== 'boolean') throw badRequest('보관 상태가 올바르지 않습니다.');
    out.active = data.active;
  }
  if (Object.hasOwn(data, 'icon')) {
    if (!Object.values(DOCUMENT_ICONS).includes(data.icon)) throw badRequest('목록에서 문서 아이콘을 골라 주세요.');
    out.icon = data.icon;
  }
  if (Object.hasOwn(data, 'writingFormat')) {
    if (!LEGACY['documents.kind'].includes(data.writingFormat)) throw badRequest('기본 작성 형식을 골라 주세요.');
    out.writingFormat = data.writingFormat;
  }
  return out;
}
function checkName(scope, name, id) {
  const reserved = LEGACY[scope]?.includes(name) && name !== id;
  if (reserved || rows(scope).some((r) => descriptor(scope, r).name === name && String(r.id) !== String(id))) throw new HttpError(409, '이미 사용 중이거나 기존 분류에 예약된 이름입니다.');
}
function create(scope, data) {
  const d = validate(scope, data);
  return tx(() => {
    checkName(scope, d.name);
    const sort = d.sort ?? Math.min(Math.max(-1, ...rows(scope).map((r) => r.sort)) + 1, 999);
    if (scope === 'expenses.category') {
      const r = run('INSERT INTO expense_categories(name,sort) VALUES (?,?)', d.name, sort);
      return describe(scope, r.lastInsertRowid);
    }
    const id = 'c_' + randomUUID();
    run('INSERT INTO catalog_entries(scope,id,name,sort,active,icon,writing_format) VALUES (?,?,?,?,1,?,?)',
      scope, id, d.name, sort, d.icon ?? null, d.writingFormat ?? null);
    return describe(scope, id);
  });
}
function update(scope, id, data) {
  const d = validate(scope, data, true);
  return tx(() => {
    const old = describe(scope, id);
    if (!old.known) throw notFound('분류');
    checkName(scope, d.name ?? old.name, old.id);
    const next = { ...old, ...d };
    if (scope === 'expenses.category') run('UPDATE expense_categories SET name=?,sort=?,active=? WHERE id=?', next.name, next.sort, next.active, old.id);
    else run('UPDATE catalog_entries SET name=?,sort=?,active=? WHERE scope=? AND id=?', next.name, next.sort, next.active, scope, old.id);
    if (scope === 'documents.kind') run('UPDATE catalog_entries SET icon=?,writing_format=? WHERE scope=? AND id=?',
      next.icon, next.writingFormat, scope, old.id);
    return describe(scope, old.id);
  });
}
// 고정된 내부 표·칸 목록만 SQL에 넣습니다. 보관된 항목도 참조 검사에 포함합니다.
const REFERENCES = Object.freeze({
  'comms.script': [['call_scripts', 'category']],
  'comms.message': [['message_templates', 'category']],
  'inventory.item': [['inv_items', 'category']],
  'inventory.vendor': [['vendors', 'category']],
  'documents.file': [['files', 'category']],
  'documents.kind': [['documents', 'doc_kind']],
  'hr.training': [['trainings', 'category']],
  'staff.jobtitle': [['users', 'job_title'], ['onboarding_templates', 'job_title']],
  'facility.equipment': [['equipment', 'category']],
  'facility.compliance': [['compliance_tasks', 'category']],
  'assistant.document': [['kb_docs', 'category']],
  'expenses.category': [['expenses', 'category_id']],
});
// 초기화 뒤 기본 서식·데모가 직접 쓰는 ID입니다. 현재 참조가 없어도 보관만 허용합니다.
const SEED_IDS = Object.freeze({
  'comms.script': LEGACY['comms.script'],
  'comms.message': LEGACY['comms.message'],
  'inventory.item': ['소모품', '재료', '약품', '기구', '사무·위생'],
  'inventory.vendor': ['재료상', '기공소', '장비업체', '소모품'],
  'documents.file': ['서식', '계약서', '교육 자료'],
  'hr.training': ['법정 의무', '기타'],
  'staff.jobtitle': ['원장', '실장', '치과위생사', '간호조무사', '코디네이터', '기타', '한의사'],
  'facility.equipment': LEGACY['facility.equipment'],
  'facility.compliance': LEGACY['facility.compliance'],
});
function remove(scope, id) {
  assertScope(scope);
  return tx(() => {
    const row = describe(scope, id);
    if (!row.known) throw notFound('분류');
    if (SEED_IDS[scope]?.includes(row.id)) throw new HttpError(409, '기본 서식과 예시 자료에서 사용하는 분류는 삭제할 수 없습니다. 더 쓰지 않으려면 보관해 주세요.');
    const used = REFERENCES[scope].some(([table, column]) => get(`SELECT 1 AS found FROM ${table} WHERE ${column}=? LIMIT 1`, row.id));
    const trainingTarget = scope === 'staff.jobtitle' && all("SELECT required_for FROM trainings WHERE required_for != 'all'")
      .some((t) => t.required_for.split(',').some((value) => value.trim() === row.id));
    if (used || trainingTarget) throw new HttpError(409, '이 분류를 사용하는 기록이 있어 삭제할 수 없습니다. 항목의 분류를 옮기거나, 더 쓰지 않으려면 보관해 주세요.');
    if (scope === 'expenses.category') run('DELETE FROM expense_categories WHERE id=?', row.id);
    else {
      if (LEGACY[scope].includes(row.id)) run('INSERT OR IGNORE INTO catalog_deletions(scope,id) VALUES (?,?)', scope, row.id);
      run('DELETE FROM catalog_entries WHERE scope=? AND id=?', scope, row.id);
    }
    return row;
  });
}
function bootstrap({ active = true } = {}) {
  tx(() => {
    for (const [scope, ids] of Object.entries(LEGACY)) ids.forEach((id, sort) => {
      if (get('SELECT 1 AS found FROM catalog_deletions WHERE scope=? AND id=?', scope, id)) return;
      run('INSERT OR IGNORE INTO catalog_entries(scope,id,name,sort,active) VALUES (?,?,?,?,?)', scope, id, id, sort, active);
    });
  });
}
function captureInitialDefaults() {
  return {
    catalogs: all('SELECT * FROM catalog_entries ORDER BY scope,id').map((r) => ({ ...r })),
    expenses: all('SELECT * FROM expense_categories ORDER BY id').map((r) => ({ ...r })),
  };
}
// G가 pending/pristine·업무 공백을 확인한 같은 setup transaction에서 관리자 생성 전에만 호출합니다.
function prepareInitialDefaults({ profile, snapshot }) {
  const p = require('../../core/profile').validateProfile(profile);
  return tx(() => {
    if (!snapshot || JSON.stringify(captureInitialDefaults()) !== JSON.stringify(snapshot) ||
      get('SELECT COUNT(*) AS n FROM users').n !== 0 || get('SELECT COUNT(*) AS n FROM expenses').n !== 0) {
      throw badRequest('초기 분류가 바뀌었거나 사용되어 기본값을 교체하지 않았습니다.');
    }
    const excluded = new Set(['유니트체어', '방사선 장비', '컴프레서', '석션', '핸드피스', '구강스캐너', '치과위생사', '치과기공사', '기공소', '방사선']);
    for (const [scope, ids] of Object.entries(LEGACY)) for (const id of ids) {
      const active = p.industry === 'hanuiwon' ? !excluded.has(id) && id !== '원장' : id !== '한의사';
      run('UPDATE catalog_entries SET active=? WHERE scope=? AND id=?', active, scope, id);
    }
    if (p.industry === 'hanuiwon') {
      // 미사용 snapshot 행만 교체하며 숫자 ID는 나머지 항목에 그대로 둡니다.
      run("DELETE FROM expense_categories WHERE name = '기공료'");
      run("UPDATE expense_categories SET keywords = '재료, 거즈, 장갑, 소모품' WHERE name = '재료비'");
    }
    return captureInitialDefaults();
  });
}
module.exports = { LEGACY, SCOPES, SCOPE_FEATURES, list, describe, resolve, create, update, remove, bootstrap, captureInitialDefaults, prepareInitialDefaults };
