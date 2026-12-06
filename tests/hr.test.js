/*
 * 이 파일이 하는 일: [D. 인사·근무] 모듈 자동 테스트
 *  - 데모 데이터, 연차 부여 계산(근로기준법 일반 규칙), 휴가 일수 계산(휴진 요일·공휴일 제외, 반차 0.5)
 *  - 연차 신청·승인·반려·취소와 권한, 부여 일수 직접 수정, 겹치는 휴가 안내, 사유 비공개
 *  - 근무표 입력·복사·근무 유형 보관, 공휴일, 교육 이수 현황표, 온보딩 진행, AI 데모, 대시보드
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, makeUser } = require('./helpers');
const lib = require('../server/modules/hr/lib');

let s;
let staff;
let staffId;
let manager;
let managerId;
before(async () => {
  s = await startServer({ demo: true });
  ({ client: staff, id: staffId } = await makeUser(s.admin, { name: '테스트직원', role: 'staff', username: 'hrstaff' }));
  ({ client: manager, id: managerId } = await makeUser(s.admin, { name: '테스트실장', role: 'manager', username: 'hrmanager', jobTitle: '실장' }));
});
after(async () => s && s.close());

// ---------- 순수 계산 ----------
test('연차 부여 계산: 1년 미만 매월 1일(최대 11일), 1년 이상 15일 + 2년마다 1일(최대 25일)', () => {
  assert.equal(lib.computedGrant('2026-01-10', '2026-10-16'), 9, '9개월 개근 → 9일');
  assert.equal(lib.computedGrant('2025-10-17', '2026-10-16'), 11, '1년 되기 하루 전 → 11일');
  assert.equal(lib.computedGrant('2025-10-16', '2026-10-16'), 15, '만 1년 → 15일');
  assert.equal(lib.computedGrant('2024-10-16', '2026-10-16'), 15, '만 2년 → 15일');
  assert.equal(lib.computedGrant('2023-10-16', '2026-10-16'), 16, '만 3년 → 16일');
  assert.equal(lib.computedGrant('2021-10-16', '2026-10-16'), 17, '만 5년 → 17일');
  assert.equal(lib.computedGrant('1996-01-01', '2026-10-16'), 25, '최대 25일');
  assert.equal(lib.computedGrant('2026-11-01', '2026-10-16'), 0, '입사 전');
  assert.equal(lib.computedGrant(null, '2026-10-16'), null);
  const p = lib.leavePeriod('2023-03-02', '2026-10-16');
  assert.deepEqual([p.start, p.end, p.year, p.n], ['2026-03-02', '2027-03-01', 2026, 3], '입사일 기준 1년 단위 기간');
});

// ---------- 데모 데이터 ----------
test('데모 데이터: 근무 유형, 공휴일, 근무표, 휴가, 교육, 온보딩', async () => {
  const types = await s.admin.get('/api/hr/shift-types');
  assert.ok(types.data.some((t) => t.code === '종일') && types.data.some((t) => t.isOff));
  const hol = await s.admin.get('/api/hr/holidays?year=2026');
  assert.ok(hol.data.rows.length >= 8);
  assert.ok(hol.data.rows.some((h) => h.date === '2026-10-09' && h.name === '한글날'));
  const sch = await s.admin.get('/api/hr/schedule');
  assert.equal(sch.status, 200);
  assert.ok(sch.data.staff.length >= 7, '원장 포함 전 직원');
  assert.ok(Object.keys(sch.data.entries).length >= 7);
  const req = await s.admin.get('/api/hr/leave/requests?status=pending');
  assert.ok(req.data.rows.length >= 2);
  const m = await s.admin.get('/api/hr/training/matrix');
  assert.ok(m.data.totals.soon >= 1 && m.data.totals.expired >= 1 && m.data.totals.missing >= 1);
  const runs = await s.admin.get('/api/hr/onboarding/runs');
  const r = runs.data.rows.find((x) => x.userName === '오민지');
  assert.ok(r && r.done > 0 && r.done < r.total, '오민지 온보딩 일부 완료');
});

// ---------- 휴가 일수 ----------
test('휴가 일수: 일요일(휴진)·공휴일은 빼고, 반차는 0.5일', async () => {
  // 2027-02-26(금) ~ 03-02(화): 28일 일요일, 3/1 삼일절 제외 → 3일
  const p = await staff.get('/api/hr/leave/preview?type=' + encodeURIComponent('연차') + '&startDate=2027-02-26&endDate=2027-03-02');
  assert.equal(p.status, 200);
  assert.equal(p.data.days, 3);
  assert.deepEqual(p.data.skipped, ['2027-02-28', '2027-03-01']);
  const half = await staff.post('/api/hr/leave/requests', { type: '오전 반차', startDate: '2027-02-26', endDate: '2027-02-28' });
  assert.equal(half.status, 201);
  assert.equal(half.data.days, 0.5);
  assert.equal(half.data.endDate, '2027-02-26', '반차는 하루짜리');
  const holidayOnly = await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-03-01', endDate: '2027-03-01' });
  assert.equal(holidayOnly.status, 400);
  const reverse = await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-03-05', endDate: '2027-03-04' });
  assert.equal(reverse.status, 400);
  // 같은 날 오후 반차는 함께 신청 가능, 같은 날 연차는 409
  assert.equal((await staff.post('/api/hr/leave/requests', { type: '오후 반차', startDate: '2027-02-26' })).status, 201);
  assert.equal((await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-02-26' })).status, 409);
});

test('휴진 요일 설정을 바꾸면 일수 계산에 반영된다 (실장 이상만 변경)', async () => {
  assert.equal((await staff.put('/api/hr/settings', { closedWeekdays: [0, 6] })).status, 403);
  assert.equal((await manager.put('/api/hr/settings', { closedWeekdays: [0, 6] })).status, 200);
  const p = await staff.get('/api/hr/leave/preview?type=' + encodeURIComponent('연차') + '&startDate=2027-04-02&endDate=2027-04-05');
  assert.equal(p.data.days, 2, '금·월만 (토·일 휴진)');
  assert.equal((await manager.put('/api/hr/settings', { closedWeekdays: [0] })).status, 200);
  assert.equal((await manager.put('/api/hr/settings', { closedWeekdays: [9] })).status, 400);
});

// ---------- 신청·승인 흐름 ----------
test('연차 신청 → 승인 → 잔여 차감, 병가는 차감 안 함', async () => {
  await s.admin.patch(`/api/admin/users/${staffId}`, { hireDate: '2023-10-01' });
  let bal = (await staff.get('/api/hr/leave/balances')).data.rows;
  assert.equal(bal.length, 1, '직원은 본인 것만');
  const before = bal[0];
  assert.equal(before.computed, 16);
  const c = await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-01-11', endDate: '2027-01-12', reason: '개인 사유' });
  assert.equal(c.status, 201);
  assert.equal(c.data.status, 'pending');
  assert.equal(c.data.days, 2);
  // 직원은 승인 불가
  assert.equal((await staff.post(`/api/hr/leave/requests/${c.data.id}/decide`, { decision: 'approved' })).status, 403);
  const ok = await manager.post(`/api/hr/leave/requests/${c.data.id}/decide`, { decision: 'approved', note: '확인' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.status, 'approved');
  assert.equal(ok.data.decidedByName, '테스트실장');
  // 이미 처리된 건은 다시 결정 불가
  assert.equal((await manager.post(`/api/hr/leave/requests/${c.data.id}/decide`, { decision: 'rejected' })).status, 400);
  // 기간(2026-10-01 ~ 2027-09-30) 안이므로 사용 2일
  bal = (await staff.get('/api/hr/leave/balances')).data.rows[0];
  assert.equal(bal.used, before.used + 2);
  // 병가는 연차에서 빼지 않음 (실장이 대신 신청 + 바로 승인)
  const sick = await manager.post('/api/hr/leave/requests', { userId: staffId, type: '병가', startDate: '2027-01-14', approve: true });
  assert.equal(sick.status, 201);
  assert.equal(sick.data.status, 'approved');
  assert.equal(sick.data.requestedByName, '테스트실장');
  assert.equal((await staff.get('/api/hr/leave/balances')).data.rows[0].used, bal.used);
  // 승인된 휴가는 근무표에 표시됨
  const sch = await staff.get('/api/hr/schedule?month=2027-01');
  assert.equal(sch.data.leaves[staffId]['2027-01-11'].type, '연차');
  assert.equal(sch.data.leaves[staffId]['2027-01-14'].type, '병가');
});

test('직원은 남의 휴가를 신청할 수 없고, 남의 사유는 볼 수 없다', async () => {
  assert.equal((await staff.post('/api/hr/leave/requests', { userId: managerId, type: '연차', startDate: '2027-05-03' })).status, 403);
  const m = await manager.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-05-04', reason: '가족 행사' });
  assert.equal(m.status, 201);
  const cal = await staff.get('/api/hr/leave/calendar?month=2027-05');
  const row = cal.data.rows.find((r) => r.id === m.data.id);
  assert.ok(row, '팀 일정에는 보임');
  assert.equal(row.reason, null, '사유는 숨김');
  assert.equal((await staff.get('/api/hr/leave/requests')).data.rows.some((r) => r.userId === managerId), false, '목록은 본인 것만');
  // 남의 대기 건 취소 불가
  assert.equal((await staff.post(`/api/hr/leave/requests/${m.data.id}/cancel`)).status, 403);
});

test('겹치는 휴가 안내와 취소', async () => {
  const a = await manager.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-06-07', endDate: '2027-06-08' });
  const p = await staff.get('/api/hr/leave/preview?type=' + encodeURIComponent('연차') + '&startDate=2027-06-08&endDate=2027-06-09');
  assert.ok(p.data.overlaps.some((o) => o.name === '테스트실장'), '같은 날 쉬는 사람 안내');
  const mine = await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-06-08' });
  assert.ok(mine.data.overlaps.some((o) => o.id === a.data.id));
  const cancel = await staff.post(`/api/hr/leave/requests/${mine.data.id}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.data.status, 'cancelled');
  assert.equal((await staff.post(`/api/hr/leave/requests/${mine.data.id}/cancel`)).status, 400, '이미 취소됨');
  // 반려
  const r = await manager.post(`/api/hr/leave/requests/${a.data.id}/decide`, { decision: 'rejected', note: '일정 조정' });
  assert.equal(r.data.status, 'rejected');
  assert.equal(r.data.decisionNote, '일정 조정');
});

test('연차 부여 일수 직접 수정과 되돌리기 (실장 이상)', async () => {
  const bal = (await manager.get('/api/hr/leave/balances')).data.rows.find((x) => x.userId === staffId);
  assert.equal((await staff.put('/api/hr/leave/grants', { userId: staffId, year: bal.period.year, days: 20 })).status, 403);
  const u = await manager.put('/api/hr/leave/grants', { userId: staffId, year: bal.period.year, days: 20, note: '회계연도 기준 조정' });
  assert.equal(u.status, 200);
  assert.equal(u.data.granted, 20);
  assert.equal(u.data.override.note, '회계연도 기준 조정');
  assert.equal((await manager.put('/api/hr/leave/grants', { userId: staffId, year: bal.period.year, days: 20.3 })).status, 400);
  const back = await manager.del(`/api/hr/leave/grants/${staffId}/${bal.period.year}`);
  assert.equal(back.data.granted, back.data.computed);
});

test('입력 검증: 종류·날짜가 잘못되면 400', async () => {
  assert.equal((await staff.post('/api/hr/leave/requests', { type: '휴가', startDate: '2027-01-04' })).status, 400);
  assert.equal((await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-13-01' })).status, 400);
  const long = await staff.post('/api/hr/leave/requests', { type: '연차', startDate: '2027-01-04', reason: 'x'.repeat(61) });
  assert.equal(long.status, 400);
  assert.match(long.data.error.message, /사유/);
});

// ---------- 근무표 ----------
test('근무표: 칸 입력·지우기, 직원은 편집 불가', async () => {
  const types = (await s.admin.get('/api/hr/shift-types')).data;
  const full = types.find((t) => t.code === '종일');
  assert.equal((await staff.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-02-02', shiftTypeId: full.id })).status, 403);
  const put = await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-02-02', shiftTypeId: full.id });
  assert.equal(put.status, 200);
  let sch = await staff.get('/api/hr/schedule?month=2027-02');
  assert.equal(sch.data.entries[staffId]['2027-02-02'].shiftTypeId, full.id);
  await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-02-02', shiftTypeId: null });
  sch = await staff.get('/api/hr/schedule?month=2027-02');
  assert.ok(!sch.data.entries[staffId] || !sch.data.entries[staffId]['2027-02-02']);
  assert.equal((await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-02-02', shiftTypeId: 99999 })).status, 400);
  assert.equal((await staff.get('/api/hr/schedule?month=2027-1')).status, 400);
});

test('근무표 복사: 한 주 패턴 반복, 전월 같은 요일, 공휴일은 건너뜀', async () => {
  const types = (await s.admin.get('/api/hr/shift-types')).data;
  const am = types.find((t) => t.code === '오전');
  // 2027-07-05(월) ~ 07-11(일) 한 주에 오전 근무 입력
  const entries = ['2027-07-05', '2027-07-06', '2027-07-07', '2027-07-08', '2027-07-09', '2027-07-10'].map((date) => ({ userId: staffId, date, shiftTypeId: am.id }));
  assert.equal((await manager.post('/api/hr/schedule/bulk', { entries })).status, 200);
  const c = await manager.post('/api/hr/schedule/copy', { month: '2027-07', mode: 'week', weekStart: '2027-07-05', untilEnd: true });
  assert.equal(c.status, 200);
  assert.ok(c.data.changed >= 18);
  let sch = await staff.get('/api/hr/schedule?month=2027-07');
  assert.equal(sch.data.entries[staffId]['2027-07-26'].shiftTypeId, am.id, '월요일 패턴 반복');
  assert.ok(!sch.data.entries[staffId]['2027-07-11'], '원본이 빈 칸(일요일)은 비워 둠');
  // 전월 같은 요일 → 8월 (8/15 광복절은 건너뜀)
  const p = await manager.post('/api/hr/schedule/copy', { month: '2027-08', mode: 'prevMonth' });
  assert.equal(p.status, 200);
  sch = await staff.get('/api/hr/schedule?month=2027-08');
  assert.equal(sch.data.entries[staffId]['2027-08-02'].shiftTypeId, am.id, '8월 첫째 월요일 ← 7월 첫째 월요일');
  assert.ok(sch.data.days.find((d) => d.date === '2027-08-15').holiday === '광복절');
  // 공휴일(2027-03-01 삼일절, 월요일)은 복사에서 건너뜀
  const feb = ['2027-02-22', '2027-02-23', '2027-02-24'].map((date) => ({ userId: staffId, date, shiftTypeId: am.id }));
  await manager.post('/api/hr/schedule/bulk', { entries: feb });
  const w = await manager.post('/api/hr/schedule/copy', { month: '2027-03', mode: 'week', weekStart: '2027-02-22', untilEnd: true });
  assert.ok(w.data.skippedHoliday >= 1);
  sch = await staff.get('/api/hr/schedule?month=2027-03');
  assert.ok(!sch.data.entries[staffId]['2027-03-01'], '삼일절은 비워 둠');
  assert.equal(sch.data.entries[staffId]['2027-03-08'].shiftTypeId, am.id);
  assert.equal((await staff.post('/api/hr/schedule/copy', { month: '2027-08', mode: 'prevMonth' })).status, 403);
});

test('근무 유형: 추가·검증, 쓰인 유형은 지우면 숨김 처리', async () => {
  assert.equal((await manager.post('/api/hr/shift-types', { code: '단축', name: '단축 근무', color: 'red' })).status, 400);
  const c = await manager.post('/api/hr/shift-types', { code: '단축', name: '단축 근무', startTime: '10:00', endTime: '16:00', hours: 5, color: '#ef4444' });
  assert.equal(c.status, 201);
  await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-09-01', shiftTypeId: c.data.id });
  const d = await manager.del(`/api/hr/shift-types/${c.data.id}`);
  assert.equal(d.data.archived, true, '근무표에 쓰여서 숨김');
  assert.ok(!(await staff.get('/api/hr/shift-types')).data.some((t) => t.id === c.data.id));
  const sch = await staff.get('/api/hr/schedule?month=2027-09');
  assert.ok(sch.data.shiftTypes.some((t) => t.id === c.data.id && t.archived), '지난 근무표 표시용으로는 남음');
  assert.equal((await staff.post('/api/hr/shift-types', { code: 'x', name: 'x' })).status, 403);
});

test('공휴일: 추가·중복 방지·고정 공휴일 넣기·삭제', async () => {
  const add = await manager.post('/api/hr/holidays', { date: '2027-02-08', name: '설날 연휴' });
  assert.equal(add.status, 201);
  assert.equal((await manager.post('/api/hr/holidays', { date: '2027-02-08', name: '중복' })).status, 400);
  const p = await staff.get('/api/hr/leave/preview?type=' + encodeURIComponent('연차') + '&startDate=2027-02-08&endDate=2027-02-09');
  assert.equal(p.data.days, 1, '추가한 공휴일 제외');
  const fixed = await manager.post('/api/hr/holidays/fixed', { year: 2028 });
  assert.equal(fixed.data.added, 8);
  assert.equal((await manager.post('/api/hr/holidays/fixed', { year: 2028 })).data.added, 0, '이미 있으면 다시 넣지 않음');
  assert.equal((await manager.del(`/api/hr/holidays/${add.data.id}`)).status, 200);
  assert.equal((await staff.post('/api/hr/holidays', { date: '2027-02-09', name: 'x' })).status, 403);
});

// ---------- 교육 ----------
test('교육 이수: 여러 명 한 번에 기록 → 현황표 상태 계산', async () => {
  const t = await manager.post('/api/hr/trainings', { name: '테스트 교육', category: '직무', cycleMonths: 12, requiredFor: 'all' });
  assert.equal(t.status, 201);
  assert.equal((await staff.post('/api/hr/training/records', { trainingId: t.data.id, userIds: [staffId], completedDate: '2026-01-01' })).status, 403);
  let m = (await staff.get('/api/hr/training/matrix')).data;
  assert.equal(m.cells[staffId][t.data.id].status, 'missing');
  const today = m.today;
  const r = await manager.post('/api/hr/training/records', { trainingId: t.data.id, userIds: [staffId, managerId], completedDate: today, hours: 1, provider: '원내 교육' });
  assert.equal(r.status, 201);
  assert.equal(r.data.added, 2);
  m = (await staff.get('/api/hr/training/matrix')).data;
  assert.equal(m.cells[staffId][t.data.id].status, 'done');
  assert.equal(m.cells[managerId][t.data.id].dday > 300, true);
  // 오래된 기록만 있는 교육은 만료
  const old = await manager.post('/api/hr/trainings', { name: '만료 테스트', cycleMonths: 6, requiredFor: '실장' });
  await manager.post('/api/hr/training/records', { trainingId: old.data.id, userIds: [managerId], completedDate: '2025-01-01' });
  m = (await staff.get('/api/hr/training/matrix')).data;
  assert.equal(m.cells[managerId][old.data.id].status, 'expired');
  assert.equal(m.cells[staffId][old.data.id].status, 'na', '대상 직종이 아니면 해당 없음');
  // 미래 이수일은 400
  assert.equal((await manager.post('/api/hr/training/records', { trainingId: t.data.id, userIds: [staffId], completedDate: '2099-01-01' })).status, 400);
  // 기록 있는 교육은 삭제 대신 사용 안 함
  const del = await manager.del(`/api/hr/trainings/${t.data.id}`);
  assert.equal(del.data.archived, true);
  const recs = await staff.get(`/api/hr/training/records?trainingId=${t.data.id}`);
  assert.equal(recs.data.rows.length, 2);
  assert.equal((await manager.del(`/api/hr/training/records/${recs.data.rows[0].id}`)).status, 200);
});

// ---------- 온보딩 ----------
test('온보딩: 템플릿 → 시작 → 체크 → 자동 완료', async () => {
  const t = await manager.post('/api/hr/onboarding/templates', { name: '테스트 템플릿', jobTitle: '치과위생사' });
  assert.equal(t.status, 201);
  const items = await manager.post(`/api/hr/onboarding/templates/${t.data.id}/items`, {
    items: [
      { title: '원내 둘러보기', phase: '첫날', ownerRole: '실장' },
      { title: '멸균 흐름 실습', phase: '첫 주' },
    ],
  });
  assert.equal(items.data.items.length, 2);
  assert.equal((await staff.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.data.id, startDate: '2026-10-01' })).status, 403);
  const run = await manager.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.data.id, startDate: '2026-10-01' });
  assert.equal(run.status, 201);
  assert.equal((await manager.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.data.id, startDate: '2026-10-01' })).status, 409, '진행 중 중복');
  const [i1, i2] = run.data.phases.flatMap((p) => p.items);
  const [source1, source2] = items.data.items;
  let d = await staff.put(`/api/hr/onboarding/runs/${run.data.id}/checks/${i1.id}`, { done: true });
  assert.equal(d.data.done, 1);
  assert.equal(d.data.phases[0].items[0].doneByName, '테스트직원');
  d = await staff.put(`/api/hr/onboarding/runs/${run.data.id}/checks/${i2.id}`, { done: true });
  assert.equal(d.data.status, 'done', '모두 체크하면 완료');
  d = await staff.put(`/api/hr/onboarding/runs/${run.data.id}/checks/${i2.id}`, { done: false });
  assert.equal(d.data.status, 'active', '하나 풀면 다시 진행 중');
  // 내 온보딩이 대시보드 할 일에 보임
  const dash = await staff.get('/api/dashboard');
  assert.ok(dash.data.todos.some((x) => x.id === `hr-onboarding-${run.data.id}` && x.progress.total === 2));
  // 다른 템플릿 항목은 체크 불가
  assert.equal((await staff.put(`/api/hr/onboarding/runs/${run.data.id}/checks/999999`, { done: true })).status, 404);
  // 순서 바꾸기·수정·삭제
  await manager.post(`/api/hr/onboarding/items/${source2.id}/move`, { dir: 'up' });
  assert.equal((await manager.patch(`/api/hr/onboarding/items/${source1.id}`, { phase: '첫 달' })).data.phase, '첫 달');
  assert.equal((await manager.post(`/api/hr/onboarding/templates/${t.data.id}/items`, { items: [{ title: '', phase: '첫날' }] })).status, 400);
  // 사용 중인 템플릿은 삭제 불가
  assert.equal((await manager.del(`/api/hr/onboarding/templates/${t.data.id}`)).status, 409);
  assert.equal((await manager.del(`/api/hr/onboarding/runs/${run.data.id}`)).status, 200);
  assert.equal((await manager.del(`/api/hr/onboarding/templates/${t.data.id}`)).status, 200);
});

test('hr_002: 관측 실행·체크·교육 이수와 높은 sequence를 보존하고 실패는 rollback', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { migrations } = require('../server/modules/hr/migrations');
  const d = new DatabaseSync(':memory:');
  try {
    d.exec(`PRAGMA foreign_keys=ON; CREATE TABLE users(id INTEGER PRIMARY KEY);
      INSERT INTO users VALUES(1); ${migrations[0].up}
      INSERT INTO onboarding_templates VALUES(1,'가상 기준','기타','x','x');
      INSERT INTO onboarding_template_items VALUES(41,1,'가상 관측 항목','첫 주','본인',7);
      INSERT INTO onboarding_runs VALUES(1,1,1,'2027-01-31','active',1,'a','b');
      INSERT INTO onboarding_runs VALUES(2,1,1,'2028-01-31','done',1,'a','b');
      INSERT INTO onboarding_runs VALUES(3,1,1,'2027-01-31','cancelled',1,'a','b');
      INSERT INTO onboarding_templates VALUES(2,'가상 빈 기준',NULL,'x','x');
      INSERT INTO onboarding_runs VALUES(4,1,2,'2027-01-31','done',1,'a','b');
      INSERT INTO onboarding_checks VALUES(81,1,41,1,'original-at','가상 보존 메모');
      INSERT INTO onboarding_checks VALUES(82,2,41,1,'original-at',NULL);
      INSERT INTO onboarding_checks VALUES(800,3,41,1,'deleted-at',NULL);
      DELETE FROM onboarding_checks WHERE id=800;
      INSERT INTO training_records VALUES(66,1,1,'2026-10-01',1,'가상기관','가상 메모',1,'x');
      INSERT INTO trainings(id,name,created_at,updated_at) VALUES(900,'가상 삭제','x','x');
      DELETE FROM trainings WHERE id=900;`);
    const rows = (table) => d.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
    const oldTrainings = rows('trainings'), records = rows('training_records'), runs = rows('onboarding_runs');
    const oldChecks = rows('onboarding_checks');
    d.exec('PRAGMA foreign_keys=OFF; BEGIN');
    assert.throws(() => {
      d.exec(migrations[1].up);
      d.exec('INSERT INTO nonexistent VALUES(1)');
    });
    d.exec('ROLLBACK; PRAGMA foreign_keys=ON;');
    assert.deepEqual(rows('onboarding_checks'), oldChecks);
    assert.deepEqual(rows('training_records'), records);
    assert.equal(d.prepare("SELECT name FROM sqlite_master WHERE name='onboarding_run_items'").get(), undefined);
    d.exec('PRAGMA foreign_keys=OFF; BEGIN;');
    d.exec(migrations[1].up);
    assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
    d.exec('COMMIT; PRAGMA foreign_keys=ON;');
    assert.deepEqual(rows('trainings'), oldTrainings);
    assert.deepEqual(rows('training_records'), records);
    assert.deepEqual(rows('onboarding_runs'), runs);
    assert.equal(rows('onboarding_run_items').length, 3);
    assert.deepEqual(d.prepare(`SELECT c.id,c.run_id,i.source_item_id AS item_id,c.done_by,c.done_at,c.note
      FROM onboarding_checks c JOIN onboarding_run_items i ON i.id=c.item_id ORDER BY c.id`).all(), oldChecks);
    assert.ok(d.prepare("SELECT seq FROM sqlite_sequence WHERE name='trainings'").get().seq >= 900);
    assert.ok(d.prepare("SELECT seq FROM sqlite_sequence WHERE name='onboarding_checks'").get().seq >= 800);
    assert.ok(d.prepare("SELECT name FROM sqlite_master WHERE name='idx_training_records'").get());
    d.exec("UPDATE trainings SET category='c_virtual' WHERE id=1");
    d.exec('DELETE FROM onboarding_template_items WHERE id=41');
    assert.equal(rows('onboarding_checks').length, 2);
    assert.equal(rows('onboarding_run_items').length, 3);
    assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(d.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  } finally { d.close(); }
});

test('실행 사본은 템플릿 추가·이름·단계·담당·삭제·순서와 독립이고 새 실행만 최신 기준', async () => {
  const db = require('../server/core/db');
  const { phaseDue } = require('../server/modules/hr/onboarding');
  const t = (await manager.post('/api/hr/onboarding/templates', { name: '가상 사본 기준' })).data;
  const template = (await manager.post(`/api/hr/onboarding/templates/${t.id}/items`, { items: [
    { title: '가상 첫 항목', phase: '첫날', ownerRole: '실장' }, { title: '가상 둘째 항목', phase: '첫날' },
  ] })).data;
  const a = await manager.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.id, startDate: '2027-01-31' });
  assert.equal(a.status, 201);
  const items = a.data.phases.flatMap((p) => p.items);
  const checked = await staff.put(`/api/hr/onboarding/runs/${a.data.id}/checks/${items[0].id}`, { done: true, note: '가상 기록' });
  const before = checked.data;
  const checkRow = db.get('SELECT * FROM onboarding_checks WHERE run_id=?', a.data.id);
  await manager.put(`/api/hr/onboarding/runs/${a.data.id}/checks/${items[0].id}`, { done: true, note: '가상 새 메모' });
  const repeated = db.get('SELECT * FROM onboarding_checks WHERE run_id=?', a.data.id);
  assert.equal(repeated.done_by, checkRow.done_by);
  assert.equal(repeated.done_at, checkRow.done_at);
  await manager.post(`/api/hr/onboarding/items/${template.items[1].id}/move`, { dir: 'up' });
  await manager.patch(`/api/hr/onboarding/items/${template.items[0].id}`, { title: '가상 변경', phase: '첫 달', ownerRole: '본인' });
  await manager.del(`/api/hr/onboarding/items/${template.items[1].id}`);
  await manager.post(`/api/hr/onboarding/templates/${t.id}/items`, { items: [{ title: '가상 새 항목', phase: '첫 주' }] });
  const old = (await staff.get(`/api/hr/onboarding/runs/${a.data.id}`)).data;
  const stable = (r) => ({ total: r.total, done: r.done, status: r.status, items: r.phases.flatMap((p) => p.items).map(({ note, ...i }) => i) });
  assert.deepEqual(stable(old), stable(before));
  await manager.patch(`/api/hr/onboarding/runs/${a.data.id}`, { status: 'done' });
  const newer = await manager.post('/api/hr/onboarding/runs', { userId: staffId, templateId: t.id, startDate: '2028-01-31' });
  assert.equal(newer.status, 201);
  assert.notDeepEqual(newer.data.phases.flatMap((p) => p.items).map((i) => i.title), items.map((i) => i.title));
  assert.equal((await staff.put(`/api/hr/onboarding/runs/${newer.data.id}/checks/${items[0].id}`, { done: true })).status, 404);
  await manager.patch(`/api/hr/onboarding/runs/${newer.data.id}`, { status: 'cancelled' });
  assert.equal((await staff.put(`/api/hr/onboarding/runs/${newer.data.id}/checks/${newer.data.phases[0].items[0].id}`, { done: true })).status, 400);
  assert.equal(phaseDue('첫 주', '2027-01-31'), '2027-02-06');
  assert.equal(phaseDue('첫 달', '2027-01-31'), '2027-02-27');
  assert.equal(phaseDue('첫 달', '2028-01-31'), '2028-02-28');
  await manager.del(`/api/hr/onboarding/runs/${a.data.id}`);
  await manager.del(`/api/hr/onboarding/runs/${newer.data.id}`);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM onboarding_run_items WHERE run_id IN (?,?)', a.data.id, newer.data.id).n, 0);
  await manager.del(`/api/hr/onboarding/templates/${t.id}`);
});

test('운영일 우선순위·점심·단축 일수·복사와 기존 휴가 값 보존', async () => {
  const original = (await manager.get('/api/hr/settings')).data;
  const normal = { kind: 'normal', openTime: '09:00', closeTime: '18:00', lunch: 'range', lunchStart: '12:00', lunchEnd: '13:00', note: '' };
  const short = { ...normal, kind: 'short', closeTime: '14:00', lunch: 'none', lunchStart: null, lunchEnd: null };
  const closed = { kind: 'closed', openTime: null, closeTime: null, lunch: 'unknown', lunchStart: null, lunchEnd: null, note: '' };
  try {
    const stored = await manager.post('/api/hr/leave/requests', { type: '병가', userId: staffId, startDate: '2027-03-04', approve: true });
    assert.equal(stored.status, 201);
    const pending = await manager.post('/api/hr/leave/requests', { type: '연차', userId: staffId, startDate: '2027-03-05' });
    assert.equal(pending.status, 201);
    assert.equal((await manager.put('/api/hr/settings', { operations: { weekdays: { 1: normal } } })).status, 200);
    assert.equal(lib.clinicDay('2027-03-01').open, false, '요일 정상시간만으로 공휴일을 열지 않음');
    const overrides = { '2027-03-01': normal, '2027-03-02': closed, '2027-02-28': short, '2027-03-03': short, '2027-03-04': closed, '2027-03-05': closed };
    const saved = await manager.put('/api/hr/settings', { operations: { overrides } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data.operations.overrides['2027-03-03'], short);
    assert.equal(lib.clinicDay('2027-03-01').source, 'date');
    assert.equal(lib.clinicDay('2027-03-01').open, true);
    assert.equal(lib.countLeaveDays('연차', '2027-02-26', '2027-03-02').days, 4);
    assert.equal(lib.countLeaveDays('오전 반차', '2027-02-28').days, 0.5);
    assert.equal(lib.countLeaveDays('연차', '2027-03-03').days, 1);
    const month = (await staff.get('/api/hr/schedule?month=2027-03')).data;
    const cal = (await staff.get('/api/hr/leave/calendar?month=2027-03')).data;
    for (const day of month.days) {
      const direct = lib.clinicDay(day.date);
      assert.equal(day.open, direct.open);
      assert.deepEqual(cal.days.find((x) => x.date === day.date), direct);
    }
    const types = (await manager.get('/api/hr/shift-types')).data;
    const full = types.find((t) => t.code === '종일');
    const am = types.find((t) => t.code === '오전');
    await manager.post('/api/hr/schedule/bulk', { entries: ['2027-02-22','2027-02-23','2027-02-24'].map((date) => ({ userId: staffId, date, shiftTypeId: full.id })) });
    await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-03-02', shiftTypeId: am.id });
    await manager.put('/api/hr/schedule/entry', { userId: staffId, date: '2027-03-03', shiftTypeId: null });
    for (const overwrite of [false, true]) {
      const copied = await manager.post('/api/hr/schedule/copy', { month: '2027-03', mode: 'week', weekStart: '2027-02-22', overwrite });
      assert.equal(copied.status, 200);
      assert.ok(copied.data.skippedClosed >= 1);
      const result = (await staff.get('/api/hr/schedule?month=2027-03')).data;
      assert.equal(result.entries[staffId]['2027-03-01'].shiftTypeId, full.id);
      assert.equal(result.entries[staffId]['2027-03-02'].shiftTypeId, am.id, '휴진 대상 기존 칸은 덮어쓰기도 보존');
      assert.equal(result.entries[staffId]['2027-03-03'].shiftTypeId, full.id, '단축일도 직원 shift 그대로');
    }
    const records = (await manager.get('/api/hr/leave/requests')).data.rows;
    for (const old of [stored.data, pending.data]) {
      const reread = records.find((r) => r.id === old.id);
      assert.equal(reread.days, old.days);
      assert.equal(reread.status, old.status);
    }
    assert.equal((await manager.post(`/api/hr/leave/requests/${pending.data.id}/decide`, { decision: 'approved' })).data.days, pending.data.days);
    const beforeInvalid = (await manager.get('/api/hr/settings')).data;
    const invalid = [
      { ...normal, openTime: '18:00' }, { ...normal, closeTime: '24:00' },
      { ...normal, closeTime: null }, { ...normal, lunchStart: '08:00' },
      { ...closed, openTime: '09:00' }, { ...short, lunchStart: '12:00' },
      { ...normal, lunch: 'invented' },
    ];
    for (const rule of invalid) assert.equal((await manager.put('/api/hr/settings', { operations: { overrides: { '2027-03-01': rule } } })).status, 400);
    for (const operations of [{ weekdays: null }, { overrides: [] }, { weekdays: { 9: normal } }, { overrides: { '2027-02-30': normal } }]) {
      assert.equal((await manager.put('/api/hr/settings', { operations })).status, 400);
    }
    assert.deepEqual((await manager.get('/api/hr/settings')).data, beforeInvalid);
    assert.equal((await staff.put('/api/hr/settings', { operations: { overrides: {} } })).status, 403);
    await manager.put('/api/hr/settings', { operations: { overrides: { '2027-03-01': null } } });
    assert.equal(lib.clinicDay('2027-03-01').open, false, '삭제하면 공휴일 휴진으로 복귀');
  } finally {
    const current = (await manager.get('/api/hr/settings')).data;
    await manager.put('/api/hr/settings', {
      closedWeekdays: original.closedWeekdays,
      operations: Object.fromEntries(['weekdays','overrides'].map((type) => [type, {
        ...Object.fromEntries(Object.keys(current.operations[type]).map((key) => [key, null])),
        ...original.operations[type],
      }])),
    });
  }
});

test('교육 사용자 분류·직종 rename/archive는 대상 의미와 기존 선택을 보존', async () => {
  const category = await manager.post('/api/catalogs/hr.training', { name: '가상 분류' });
  const job = await manager.post('/api/catalogs/staff.jobtitle', { name: '가상 직종' });
  assert.equal(category.status, 201);
  assert.equal(job.status, 201);
  const created = await manager.post('/api/hr/trainings', { name: '가상 사용자 교육', category: category.data.id, requiredFor: job.data.id });
  assert.equal(created.status, 201);
  const t = created.data;
  await manager.patch(`/api/catalogs/hr.training/${category.data.id}`, { name: '가상 분류 변경', active: false });
  await manager.patch(`/api/catalogs/staff.jobtitle/${job.data.id}`, { name: '가상 직종 변경', active: false });
  const reread = (await manager.get('/api/hr/trainings')).data.rows.find((r) => r.id === t.id);
  assert.equal(reread.category, category.data.id);
  assert.equal(reread.catalog.name, '가상 분류 변경');
  assert.equal(reread.requiredFor, job.data.id);
  assert.equal(reread.requiredForCatalogs[0].name, '가상 직종 변경');
  assert.equal((await manager.patch(`/api/hr/trainings/${t.id}`, { category: t.category, requiredFor: t.requiredFor })).status, 200);
  assert.equal((await manager.post('/api/hr/trainings', { name: '가상 거절', category: t.category })).status, 400);
  assert.equal((await manager.post('/api/hr/trainings', { name: '가상 거절', requiredFor: t.requiredFor })).status, 400);
  for (const requiredFor of ['', 'all,실장', '실장,실장', '가상 미등록']) {
    assert.equal((await manager.post('/api/hr/trainings', { name: '가상 거절', requiredFor })).status, 400);
  }
  const db = require('../server/core/db');
  db.run('UPDATE trainings SET required_for=?,category=? WHERE id=?', '가상 과거 직종', '가상 과거 분류', t.id);
  assert.equal((await manager.patch(`/api/hr/trainings/${t.id}`, { category: '가상 과거 분류', requiredFor: '가상 과거 직종' })).status, 200);
  assert.equal((await staff.post('/api/hr/trainings', { name: '가상 거절' })).status, 403);
});

test('AI 온보딩 항목 초안(데모)이 직종과 메모를 반영한 항목 목록을 돌려준다', async () => {
  const r = await manager.post('/api/ai/run', { feature: 'hr.onboarding', input: { jobTitle: '데스크', notes: '전자차트 사용법\n주차 등록 방법' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.demo, true);
  const items = r.data.data.items;
  assert.ok(items.length >= 10 && items.length <= 15);
  assert.ok(items.every((i) => ['첫날', '첫 주', '첫 달'].includes(i.phase) && i.title));
  assert.ok(items.some((i) => i.title.includes('전자차트')), '메모 반영');
  const bad = await manager.post('/api/ai/run', { feature: 'hr.onboarding', input: { jobTitle: '' } });
  assert.equal(bad.status, 400);
});

test('AI 온보딩 보호 라벨과 값은 같은 100자 항목에 남고 전체 메모를 보존', async () => {
  const { createRequestScope } = require('../server/ai/pii');
  const feature = require('../server/modules/hr/onboarding').aiFeatures[0];
  for (const prefixLength of [0, 24, 80, 96, 99, 100]) {
    const notes = '가'.repeat(prefixLength) + ' 환자명: 홍가람 차트번호: aB-00017 운영 전달 확인\n성명:\n홍가람 등록번호:\naB-00017\n' +
      '점심 전화는 받지 않습니다. NOT_OPEN_LUNCH\n셋째 줄 DO_NOT_INVENT_HOURS';
    const scope = createRequestScope();
    try {
      const safe = scope.prepare({ jobTitle: '직원', notes });
      const text = scope.sanitize(feature.demo(safe));
      const wire = require('../server/ai/service').extractJson(text);
      assert.ok(wire.every((i) => i.title.length <= 100));
      const result = scope.restoreValidated(wire, (value) => value);
      assert.ok(result.every((i) => i.title.length <= 100));
      assert.ok(result.some((i) => i.title.includes('환자명: 홍가람')));
      assert.ok(result.some((i) => i.title.includes('차트번호: aB-00017')));
      assert.ok(result.some((i) => i.title.includes('성명: 홍가람')));
      assert.ok(result.some((i) => i.title.includes('등록번호: aB-00017')));
      assert.ok(result.map((i) => i.title).join('').replace(/\s/g, '').startsWith(notes.replace(/\s/g, '')));
    } finally { scope.clear(); }
  }
});

test('AI 메모 뒷부분·부정문·셋째 줄 보존과 선택 직종 의미는 표시명과 독립', async () => {
  const notes = ['가상 첫줄 ' + '가'.repeat(110) + ' NOT_OPEN_LUNCH',
    '가상 둘째 줄 STAFF_POLICY_UNSET', '가상 셋째 줄 DO_NOT_INVENT_HOURS'].join('\n');
  const first = await manager.post('/api/ai/run', { feature: 'hr.onboarding',
    input: { jobTitle: '데스크', jobTitleId: '치과위생사', notes } });
  assert.equal(first.status, 200);
  const combined = first.data.data.items.map((i) => i.title).join('');
  for (const sentinel of ['NOT_OPEN_LUNCH', 'STAFF_POLICY_UNSET', 'DO_NOT_INVENT_HOURS']) assert.ok(combined.includes(sentinel));
  assert.ok(first.data.data.items.every((i) => i.title.length <= 100));
  const catalogs = require('../server/modules/catalogs/store');
  const original = catalogs.describe('staff.jobtitle', '치과위생사');
  try {
    catalogs.update('staff.jobtitle', original.id, { name: '가상 데스크 이름' });
    const renamed = await manager.post('/api/ai/run', { feature: 'hr.onboarding',
      input: { jobTitle: '가상 다른 자유 설명', jobTitleId: original.id, notes } });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.data.data.items, first.data.data.items);
  } finally { catalogs.update('staff.jobtitle', original.id, { name: original.name }); }
  const excessive = await manager.post('/api/ai/run', { feature: 'hr.onboarding',
    input: { jobTitle: '데스크', notes: Array.from({ length: 21 }, (_, i) => `VIRTUAL_${i}`).join('\n') } });
  assert.equal(excessive.status, 400);
});

// ---------- 대시보드 ----------
test('대시보드: 오늘 근무, 승인 대기 연차(실장 이상), 교육 기한', async () => {
  const d = await s.admin.get('/api/dashboard');
  assert.equal(d.status, 200);
  assert.ok(Array.isArray(d.data.today.working) && Array.isArray(d.data.today.off));
  const pending = d.data.todos.find((t) => t.id === 'hr-leave-pending');
  assert.ok(pending && pending.href === '#/leave?tab=pending' && pending.level === 'warn');
  assert.ok(d.data.upcoming.some((u) => u.module === 'hr' && u.dday < 0), '만료된 교육');
  assert.ok(d.data.upcoming.some((u) => u.module === 'hr' && u.dday >= 0 && u.dday <= 30), '임박한 교육');
  const sd = await staff.get('/api/dashboard');
  assert.ok(!sd.data.todos.some((t) => t.id === 'hr-leave-pending'), '직원에게는 승인 대기 없음');
});
