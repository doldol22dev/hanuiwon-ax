/*
 * 이 파일이 하는 일: 기존 계정과 연결된 직원관리와 대표원장 전용 연락처·주소·생년월일을 관리합니다.
 * 개인정보는 공개 직원 목록(users)에 더하지 않고 별도 표에 둡니다.
 */
const { all, get, run, tx } = require('../../core/db');
const { requireRole } = require('../../core/auth');
const { v, idParam } = require('../../core/validate');
const { badRequest, notFound } = require('../../core/errors');
const { audit } = require('../../core/audit');
const time = require('../../core/time');
const catalogs = require('../catalogs/store');

const migrations = [{
  id: 'hr_staff_001',
  up: `CREATE TABLE hr_staff_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    phone TEXT,
    address TEXT,
    birth_date TEXT,
    updated_at TEXT NOT NULL
  );`,
}];
const resetTables = ['hr_staff_profiles'];

const STAFF_SQL = `SELECT u.id, u.name, u.role, u.status, u.job_title AS jobTitle,
  u.hire_date AS hireDate, p.phone, p.address, p.birth_date AS birthDate
  FROM users u LEFT JOIN hr_staff_profiles p ON p.user_id = u.id`;
const ORDER = `ORDER BY u.status = 'active' DESC,
  CASE u.role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.id`;

function staffView(row) {
  return { ...row, jobTitleCatalog: catalogs.describe('staff.jobtitle', row.jobTitle) };
}

const schema = v.object({
  name: v.string({ min: 1, max: 30, label: '이름' }),
  jobTitle: v.string({ min: 1, max: 200, label: '직종' }),
  hireDate: v.date({ optional: true, label: '입사일' }),
  phone: v.string({ max: 30, optional: true, label: '개인 연락처', pattern: /^[0-9+(). -]+$/ }),
  address: v.string({ max: 300, optional: true, label: '주소' }),
  birthDate: v.date({ optional: true, label: '생년월일' }),
}).partial();

function register(r) {
  const admin = requireRole('admin');

  r.get('/staff', admin, (req, res) => {
    res.json({ rows: all(`${STAFF_SQL} ${ORDER}`).map(staffView) });
  });

  r.get('/staff/contacts', admin, (req, res) => {
    const rows = all(`SELECT u.name, u.job_title AS jobTitle, p.phone
      FROM users u LEFT JOIN hr_staff_profiles p ON p.user_id = u.id
      WHERE u.status = 'active' ${ORDER}`);
    res.json({ rows: rows.map((row) => ({
      name: row.name,
      jobTitle: catalogs.describe('staff.jobtitle', row.jobTitle).name,
      phone: row.phone,
    })) });
  });

  r.patch('/staff/:id', admin, (req, res) => {
    const id = idParam(req.params.id);
    const current = get(`${STAFF_SQL} WHERE u.id = ?`, id);
    if (!current) throw notFound('직원');
    const body = req.body;
    const fields = ['name', 'jobTitle', 'hireDate', 'phone', 'address', 'birthDate'];
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
      Object.keys(body).some((key) => !fields.includes(key) || (body[key] !== null && typeof body[key] !== 'string'))) {
      throw badRequest('직원 양식의 이름·직종·입사일·개인 연락처·주소·생년월일만 입력해 주세요.');
    }
    const data = schema.parse(body);
    if ('jobTitle' in data) {
      data.jobTitle = catalogs.resolve('staff.jobtitle', { id: data.jobTitle }, { currentId: current.jobTitle });
    }
    const next = { ...current, ...data };
    const now = time.nowIso();
    tx(() => {
      run('UPDATE users SET name = ?, job_title = ?, hire_date = ?, updated_at = ? WHERE id = ?',
        next.name, next.jobTitle, next.hireDate, now, id);
      run(`INSERT INTO hr_staff_profiles(user_id,phone,address,birth_date,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone, address=excluded.address,
        birth_date=excluded.birth_date, updated_at=excluded.updated_at`,
      id, next.phone, next.address, next.birthDate, now);
      // 일반 활동 기록에는 개인정보 값이나 이름 변경 전후를 남기지 않습니다.
      audit(req, 'update', 'hr_staff_profiles', id, '직원 양식 수정');
    });
    res.json(staffView(get(`${STAFF_SQL} WHERE u.id = ?`, id)));
  });
}

/** 명시적인 한의원 데모 준비에서만 호출합니다. 기존 양식은 덮어쓰지 않습니다. */
function seedProfiles({ users, profile }) {
  if (profile?.industry !== 'hanuiwon') return { seeded: false, userIds: [] };
  return tx(() => {
    const examples = [
      [users.manager, '010-0000-1001', '서울특별시 은평구 예시로 12', '1988-03-14'],
      [users.hyg1, '010-0000-1002', '서울특별시 마포구 예시길 24', '1993-07-22'],
      [users.nurse, '010-0000-1003', '서울특별시 서대문구 예시로 36', '1997-11-05'],
    ];
    const userIds = [];
    const now = time.nowIso();
    for (const [userId, phone, address, birthDate] of examples) {
      if (!userId) continue;
      const result = run(`INSERT INTO hr_staff_profiles(user_id,phone,address,birth_date,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING`, userId, phone, address, birthDate, now);
      if (result.changes) userIds.push(userId);
    }
    return { seeded: userIds.length > 0, userIds };
  });
}

module.exports = { migrations, register, resetTables, seedProfiles };
