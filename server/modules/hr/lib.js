/*
 * 이 파일이 하는 일: [D. 인사·근무] 모듈 안에서 여러 기능(근무표·연차·교육·온보딩)이 함께 쓰는 계산 도우미입니다.
 *
 *   - 직원 목록(활성 직원)            : activeStaff()
 *   - 휴진 요일·공휴일 확인            : closedWeekdays(), holidayMap(), isClinicOpen()
 *   - 연차·휴가 일수 계산              : countLeaveDays()  (휴진 요일·공휴일 제외, 반차 = 0.5일)
 *   - 연차 부여 일수(근로기준법 일반 규칙): leavePeriod(), computedGrant()
 *
 * 연차 계산 기준 (docs/DECISIONS.md D-13)
 *   "입사일 기준"으로 계산합니다. 연차 기간은 입사일부터 1년 단위입니다.
 *     예) 입사일 2023-03-02 → 2026-03-02 ~ 2027-03-01 이 한 기간
 *   - 입사 1년 미만: 1개월 개근할 때마다 1일 (최대 11일). 이 앱은 "개근"으로 가정하고 지난 개월 수만큼 줍니다.
 *   - 입사 1년 이상: 15일 + 3년 이상 근속부터 2년마다 1일 추가 (최대 25일)
 *       근속 1~2년 15일, 3~4년 16일, 5~6년 17일 … 21년 이상 25일
 *   - 병원마다 회계연도 기준 등으로 다르게 운영할 수 있어, 실장 이상이 기간별 부여 일수를 직접 고칠 수 있습니다(leave_grants).
 *   - 5인 미만 사업장은 연차 규정이 적용되지 않는 등 예외가 있습니다. 화면에 "노무사 확인" 안내를 둡니다. (법률 자문 아님)
 */
const { all, get } = require('../../core/db');
const { getSetting } = require('../../core/settings');
const time = require('../../core/time');
const { v } = require('../../core/validate');
const { badRequest } = require('../../core/errors');
const catalogs = require('../catalogs/store');

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

const LEAVE_TYPES = ['연차', '오전 반차', '오후 반차', '병가', '경조사', '공가', '기타'];
/** 반나절(0.5일)로 세는 종류 */
const HALF_TYPES = ['오전 반차', '오후 반차'];
/** 연차에서 빼는 종류 (병가·경조사·공가·기타는 연차에서 빼지 않음) */
const DEDUCT_TYPES = ['연차', '오전 반차', '오후 반차'];

const LEAVE_STATUS_LABEL = { pending: '승인 대기', approved: '승인', rejected: '반려', cancelled: '취소' };

/** 근무표·연차·교육에 나오는 직원 = 지금 재직 중(active)인 모든 사용자 (원장 → 실장 → 직원 순) */
function activeStaff() {
  return all(
    `SELECT id, name, role, job_title AS jobTitle, hire_date AS hireDate, color FROM users
     WHERE status = 'active'
     ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, id`
  ).map((u) => ({ ...u, jobTitleCatalog: catalogs.describe('staff.jobtitle', u.jobTitle) }));
}

function activeUser(id) {
  const u = get("SELECT id, name, role, job_title AS jobTitle, hire_date AS hireDate, color FROM users WHERE id = ? AND status = 'active'", id);
  return u ? { ...u, jobTitleCatalog: catalogs.describe('staff.jobtitle', u.jobTitle) } : u;
}

/** 병원 정기 휴진 요일 (0=일 ~ 6=토). 기본값은 일요일 */
function closedWeekdays() {
  const s = getSetting('hr');
  if (s && Array.isArray(s.closedWeekdays)) return s.closedWeekdays.filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  return [0];
}

/** 기간 안의 공휴일 { 'YYYY-MM-DD': '이름' } */
function holidayMap(from, to) {
  const out = {};
  for (const h of all('SELECT date, name FROM holidays WHERE date BETWEEN ? AND ? ORDER BY date', from, to)) out[h.date] = h.name;
  return out;
}

/** 진료하는 날인지 (휴진 요일도 아니고 공휴일도 아님) */
function isClinicOpen(date, closed, holidays) {
  return clinicDay(date, { settings: { ...hrSettings(), closedWeekdays: closed }, holidays }).open;
}

function hrSettings() {
  const s = getSetting('hr') || {};
  return { ...s, closedWeekdays: closedWeekdays(), operations: { weekdays: s.operations?.weekdays || {}, overrides: s.operations?.overrides || {} } };
}

/** 날짜 예외만 공휴일을 열 수 있습니다. 요일의 정상 시간만으로 공휴일을 열지 않습니다. */
function clinicDay(date, context = {}) {
  const settings = context.settings || hrSettings();
  const holidays = context.holidays || holidayMap(date, date);
  const operations = settings.operations || {};
  const holiday = holidays[date] || null;
  const weekday = time.weekday(date);
  const explicit = operations.overrides?.[date];
  const weekly = operations.weekdays?.[weekday];
  const rule = explicit || (!holiday && weekly);
  const open = rule ? rule.kind !== 'closed' : !holiday && !(settings.closedWeekdays || [0]).includes(weekday);
  return {
    date, open, kind: open ? (rule?.kind || 'normal') : 'closed',
    openTime: rule?.openTime || null, closeTime: rule?.closeTime || null,
    lunch: rule?.lunch || 'unknown', lunchStart: rule?.lunchStart || null, lunchEnd: rule?.lunchEnd || null,
    note: rule?.note || '', source: explicit ? 'date' : holiday ? 'holiday' : weekly ? 'weekday' : 'legacy', holiday,
  };
}

function dayRule(value) {
  const fail = () => { throw badRequest('운영시간을 확인해 주세요. 시작보다 종료가 늦어야 하고 점심은 운영시간 안이어야 합니다.'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const keys = ['kind','openTime','closeTime','lunch','lunchStart','lunchEnd','note'];
  if (Object.keys(value).some((k) => !keys.includes(k))) fail();
  const { kind, openTime = null, closeTime = null, lunch, lunchStart = null, lunchEnd = null, note = '' } = value;
  if (!['normal','short','closed'].includes(kind) || !['unknown','none','range'].includes(lunch) || typeof note !== 'string' || note.length > 100) fail();
  const validTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  if (kind === 'closed') {
    if (openTime !== null || closeTime !== null || lunch !== 'unknown' || lunchStart !== null || lunchEnd !== null) fail();
  } else {
    if (!validTime(openTime) || !validTime(closeTime) || openTime >= closeTime) fail();
    if (lunch === 'range') {
      if (!validTime(lunchStart) || !validTime(lunchEnd) || !(openTime < lunchStart && lunchStart < lunchEnd && lunchEnd < closeTime)) fail();
    } else if (lunchStart !== null || lunchEnd !== null) fail();
  }
  return { kind, openTime, closeTime, lunch, lunchStart, lunchEnd, note: note.trim() };
}

/** 생략은 보존, null 항목은 삭제합니다. 모든 검사를 마친 뒤 호출자가 한 번 저장합니다. */
function mergeHrSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('운영 설정을 확인해 주세요.');
  const next = hrSettings();
  if ('closedWeekdays' in patch) {
    const d = v.object({ closedWeekdays: v.array(v.int({ min: 0, max: 6, label: '요일' }), { max: 7, label: '휴진 요일' }) }).parse(patch);
    next.closedWeekdays = [...new Set(d.closedWeekdays)].sort();
  }
  if ('operations' in patch) {
    const op = patch.operations;
    if (!op || typeof op !== 'object' || Array.isArray(op) || Object.keys(op).some((k) => !['weekdays','overrides'].includes(k))) throw badRequest('운영 규칙 목록을 확인해 주세요.');
    for (const type of ['weekdays','overrides']) {
      next.operations[type] = { ...next.operations[type] };
      if (!(type in op)) continue;
      const map = op[type];
      if (!map || typeof map !== 'object' || Array.isArray(map)) throw badRequest('운영 규칙 목록을 확인해 주세요.');
      for (const [key, value] of Object.entries(map)) {
        if (type === 'weekdays' ? !/^[0-6]$/.test(key) : !time.isValidDate(key)) throw badRequest('운영 규칙의 요일이나 날짜를 확인해 주세요.');
        if (value === null) delete next.operations[type][key];
        else next.operations[type][key] = dayRule(value);
      }
    }
  }
  for (const map of Object.values(next.operations)) for (const value of Object.values(map)) dayRule(value);
  return next;
}

/** from ~ to 날짜 목록 (양 끝 포함, 최대 400일) */
function dateRange(from, to) {
  const out = [];
  let d = from;
  while (d <= to && out.length < 400) {
    out.push(d);
    d = time.addDays(d, 1);
  }
  return out;
}

/**
 * 휴가 일수 계산
 *  - 휴진 요일과 공휴일은 빼고 셉니다. (그날은 원래 쉬는 날이므로)
 *  - 반차는 하루짜리만 가능하고 0.5일입니다.
 * @returns {{ days:number, dates:string[], skipped:string[] }}
 */
function countLeaveDays(type, startDate, endDate) {
  const end = HALF_TYPES.includes(type) ? startDate : endDate || startDate;
  const settings = hrSettings();
  const hol = holidayMap(startDate, end);
  const dates = [];
  const skipped = [];
  for (const d of dateRange(startDate, end)) (clinicDay(d, { settings, holidays: hol }).open ? dates : skipped).push(d);
  const days = HALF_TYPES.includes(type) ? (dates.length ? 0.5 : 0) : dates.length;
  return { days, dates, skipped, endDate: end };
}

/**
 * 연차 기간(입사일 기준 1년 단위) 구하기
 * @param {string} hireDate 입사일
 * @param {string} refDate 기준일(보통 오늘)
 * @returns {{ n:number, start:string, end:string, year:number } | null}
 *   n = 기준일까지 다 채운 근속 연수, year = 기간이 시작한 해(부여 일수 수정 기록의 열쇠로 씀)
 */
function leavePeriod(hireDate, refDate) {
  if (!hireDate || !time.isValidDate(hireDate)) return null;
  let n = 0;
  if (refDate > hireDate) {
    while (n < 80 && time.addMonths(hireDate, 12 * (n + 1)) <= refDate) n++;
  }
  const start = time.addMonths(hireDate, 12 * n);
  const end = time.addDays(time.addMonths(hireDate, 12 * (n + 1)), -1);
  return { n, start, end, year: Number(start.slice(0, 4)) };
}

/** 입사 후 다 채운 개월 수 (기준일까지, 최대 limit) */
function fullMonths(hireDate, refDate, limit = 11) {
  let m = 0;
  while (m < limit && time.addMonths(hireDate, m + 1) <= refDate) m++;
  return m;
}

/**
 * 근로기준법 일반 규칙에 따른 연차 일수 (자동 계산값)
 *  - 1년 미만: 지난 개월 수 × 1일 (최대 11일)
 *  - 1년 이상: 15일 + (근속연수-1)/2 (소수점 버림), 최대 25일
 */
function computedGrant(hireDate, refDate) {
  const p = leavePeriod(hireDate, refDate);
  if (!p) return null;
  if (p.n === 0) return refDate < hireDate ? 0 : fullMonths(hireDate, refDate, 11);
  return Math.min(25, 15 + Math.floor((p.n - 1) / 2));
}

/** 주소의 ?month=YYYY-MM 확인 (없으면 이번 달, 형식이 틀리면 400) */
function monthParam(val) {
  if (!val) return time.thisMonth();
  return v.object({ month: v.month({ label: '월' }) }).parse({ month: val }).month;
}

/** 기간 [from,to]와 겹치는 다른 사람의 휴가 (승인·대기) */
function overlappingLeaves(from, to, { excludeUserId, excludeId } = {}) {
  return all(
    `SELECT l.id, l.user_id AS userId, u.name, l.type, l.start_date AS startDate, l.end_date AS endDate, l.status
     FROM leave_requests l JOIN users u ON u.id = l.user_id
     WHERE l.status IN ('approved','pending') AND l.start_date <= ? AND l.end_date >= ?
       AND (? IS NULL OR l.user_id != ?) AND (? IS NULL OR l.id != ?)
     ORDER BY l.start_date, u.name`,
    to,
    from,
    excludeUserId ?? null,
    excludeUserId ?? null,
    excludeId ?? null,
    excludeId ?? null
  );
}

module.exports = {
  hrSettings, clinicDay, mergeHrSettings,
  WEEK,
  LEAVE_TYPES,
  HALF_TYPES,
  DEDUCT_TYPES,
  LEAVE_STATUS_LABEL,
  activeStaff,
  activeUser,
  closedWeekdays,
  holidayMap,
  isClinicOpen,
  dateRange,
  countLeaveDays,
  leavePeriod,
  fullMonths,
  computedGrant,
  overlappingLeaves,
  monthParam,
};
