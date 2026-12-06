/*
 * 이 파일이 하는 일: 체크리스트 데모 데이터를 넣습니다.
 *   - 템플릿 3개: 오픈 체크(월~토), 마감 체크(월~토), 주간 점검(금)
 *   - 지난 30일 기록: 대부분 완료, 가끔 빠뜨린 날·덜 끝낸 날이 있어 "기록" 탭이 자연스럽게 보이도록
 *   - 오늘: 오픈 체크는 일부만 진행, 마감·주간 점검은 아직 시작 전 (대시보드에 할 일로 보임)
 */
const { run, get } = require('../../core/db');
const time = require('../../core/time');

const TEMPLATES = [
  {
    name: '오픈 체크',
    timing: 'open',
    weekdays: '1,2,3,4,5,6',
    description: '첫 진료 시작 전에 확인합니다. 출근 순서대로 나눠서 체크하세요.',
    hour: 8,
    minute: 48,
    items: [
      ['컴프레서·석션 전원 켜기', '작동음과 압력 게이지(초록 범위) 확인', 1],
      ['유니트체어 수관 플러싱 2분', '모든 체어의 핸드피스·3way 시린지 물 빼기', 1],
      ['멸균기 예열 / 전날 BI 결과 확인', '결과는 멸균기 기록 메뉴에 입력', 1],
      ['진료실 표면 소독', '체어·라이트 손잡이·트레이 테이블·스위치', 1],
      ['오늘 예약 현황 확인', '첫 예약 시간과 미리 준비할 기구 확인', 1],
      ['전화 자동응답 해제', '', 1],
      ['대기실 정리·환기', '안내문 정리, 창문 10분 열기', 1],
      ['손 소독제·종이컵·휴지 보충', '', 0],
      ['X-ray 장비 전원·센서 확인', '', 1],
      ['정수기·커피머신 물 보충', '', 0],
    ],
  },
  {
    name: '마감 체크',
    timing: 'close',
    weekdays: '1,2,3,4,5,6',
    description: '마지막 진료가 끝난 뒤 확인합니다. 마지막 퇴근자가 잠금까지 확인해 주세요.',
    hour: 18,
    minute: 36,
    items: [
      ['사용 기구 세척 후 멸균기 가동', '마지막 회차 시작 시각을 멸균기 기록에 입력', 1],
      ['석션 라인 세척액 흡입', '체어마다 물 1컵 + 세척액', 1],
      ['유니트체어 표면 소독·커버 교체', '', 1],
      ['의료폐기물 밀봉 후 보관 장소로 이동', '보관 용기 뚜껑 닫힘 확인', 1],
      ['컴프레서 물 빼기(드레인) 후 전원 끄기', '', 1],
      ['냉장 보관 재료 문 닫힘·온도 확인', '2~8℃', 1],
      ['내일 예약 확인·준비물 메모', '필요하면 인수인계 보드에 남기기', 1],
      ['전화 자동응답 설정', '', 1],
      ['카드 단말기 마감 정산', '', 1],
      ['창문·출입문 잠금, 조명·냉난방 끄기', '보안 경비 설정 포함', 1],
    ],
  },
  {
    name: '주간 점검',
    timing: 'weekly',
    weekdays: '5',
    description: '매주 금요일 진료 마감 후 진행합니다.',
    hour: 18,
    minute: 50,
    items: [
      ['유니트체어 수관 소독', '소독제 희석 비율 확인 후 30분 유지', 1],
      ['석션 트랩(필터) 청소', '장갑·보안경 착용', 1],
      ['응급키트·비상약 유효기간 확인', '에피네프린·산소통 압력 포함', 1],
      ['자동심장충격기(AED) 상태 표시 확인', '초록 표시등', 1],
      ['소독제·멸균 파우치 재고 확인', '부족하면 재고 메뉴에서 발주 요청', 1],
      ['멸균기 챔버·개스킷 청소', '', 1],
      ['냉장고 정리·유효기간 지난 재료 분리', '', 0],
      ['소화기 압력 게이지 확인', '바늘이 초록 범위인지', 0],
    ],
  },
];
const HANUIWON_ITEMS = [
  [
    '침구실 사용 전 상태 확인', '치료실 통로와 비상구 주변 확인', '점검 대상 장비의 외관과 이상 표시 확인',
    '침구실 정리 상태 확인', '오늘 운영 공지와 준비할 업무 확인', '전화 안내 설정 확인',
    '대기 공간 정리 상태 확인', '장갑·거즈 등 소모품 잔량 확인', '장비 점검 요청과 사용 전 확인 사항 확인', '공용 비품 보충 필요 여부 확인',
  ],
  [
    '침구실 사용 후 정리 확인', '장비의 사용 후 상태와 이상 여부 확인', '공용 작업대 정리 확인',
    '폐기물 보관 상태와 확인 요청 확인', '장비 종료 절차의 담당자 확인', '보관 물품 상태와 표시 확인',
    '다음 운영일 준비할 물품 메모', '전화 안내 설정 확인', '미완료 업무와 인수인계 확인', '창문·출입문과 조명 상태 확인',
  ],
  [
    '침구실 물품 보관 상태 확인', '장비 점검 요청의 처리 상태 확인', '비상용품의 표시와 점검 필요 여부 확인',
    '안전 안내와 비상구 표시 확인', '장갑·거즈 등 소모품 발주 필요 여부 확인', '장비 설명서와 담당 연락 경로 확인',
    '유효기간 표시 물품의 분리 확인 필요 여부', '시설 점검 요청과 미완료 사항 확인',
  ],
];
function templatesFor(ctx) {
  if (ctx.profile?.industry !== 'hanuiwon') return TEMPLATES;
  const hints = [
    [
      '전날 마감 메모와 사용 보류 표지를 먼저 확인',
      '카트·박스가 통로와 비상구를 막지 않는지 확인',
      '전원선·고정대 이상은 사용 전 실장에게 보고',
      '침상 커버와 공용 수납함의 정리 상태 확인',
      '당일 근무표, 납품 예정, 업체 방문 일정 함께 확인',
      '대표전화 착신과 휴진 안내가 오늘 일정과 맞는지 확인',
      '의자·안내판·우산 보관대와 바닥 상태 확인',
      '장갑 S·거즈 부족분은 구매목록에 수량을 적기',
      '온열기 2번은 점검 완료 확인 전 사용 보류 유지',
      '종이컵·핸드타올 부족분을 공용 비품함에서 보충',
    ],
    [
      '사용한 커버와 정리할 비품이 남지 않았는지 확인',
      '이상 증상은 장비 이름·위치와 함께 점검 이력에 기록',
      '카트와 작업대는 원내 정리 순서에 따라 마감',
      '분리 보관·수거 일정은 원내 담당자가 확인',
      '전원 종료 순서는 장비 설명서와 원내 안내를 따르기',
      '물품 포장 손상·유효기간 표시와 보관 위치 확인',
      '다음 근무자가 채울 품목·수량·위치를 인수인계',
      '야간·휴진 자동 안내가 다음 운영 일정과 맞는지 확인',
      '업체 회신 대기와 부분 배송 잔량을 다음 담당자에게 전달',
      '마지막 퇴근자가 출입문·창문·조명을 순서대로 확인',
    ],
    [
      '멸균침 규격·부항컵·거즈의 잔량과 포장 상태 확인',
      '방문 예정일이 없는 점검 요청은 업체에 회신 요청',
      '구급함 비품과 표시를 담당자와 확인하고 보충 요청',
      '대피 안내판과 비상구 앞 적치물 여부 확인',
      '구매목록 중 아직 발주하지 않은 항목을 실장과 대조',
      '장비별 설명서·모델명·수리 연락처 최신 여부 확인',
      '만료·손상 물품은 사용 가능 재고와 분리해 담당자에게 전달',
      '전주 미완료 건의 다음 담당자와 확인 예정일 기록',
    ],
  ];
  return TEMPLATES.map((t, ti) => ({
    ...t,
    description: ['진료 시작 전 치료실·데스크 준비와 전날 인수인계 확인', '진료 종료 후 정리·사용 보류 장비·다음 근무자 인수인계', '실장과 함께 소모품 발주·점검 요청·공용 공간을 주간 점검'][ti],
    items: HANUIWON_ITEMS[ti].map((text, i) => [text, hints[ti][i], t.items[i][2]]),
  }));
}

// 매번 같은 결과가 나오는 간단한 난수 (실행할 때마다 데모 화면이 달라지지 않게)
function rng(seedNum) {
  let x = seedNum % 2147483647 || 1;
  return () => {
    x = (x * 48271) % 2147483647;
    return x / 2147483647;
  };
}

function isoAt(date, h, m) {
  const d = time.parseDate(date);
  d.setHours(h, m, Math.floor((m * 7) % 60));
  return d.toISOString();
}

function seed(ctx) {
  const { users, today } = ctx;
  const nameOf = (id) => (id ? (get('SELECT name FROM users WHERE id = ?', id) || {}).name : null);
  const openers = [users.hyg1, users.nurse, users.desk, users.hyg2].filter(Boolean);
  const closers = [users.hyg2, users.hyg3, users.nurse, users.manager].filter(Boolean);
  const weekly = [users.manager, users.hyg1].filter(Boolean);
  const pickers = { open: openers, close: closers, weekly };
  const rand = rng(20261016);
  // 지난 30일치 기록을 만들고, 템플릿 시작일도 30일 전으로 (기록 탭의 30일 칸이 꽉 차게)
  const DAYS_BACK = 30;
  const startDate = time.addDays(today, -DAYS_BACK);
  const created = isoAt(startDate, 9, 0);

  templatesFor(ctx).forEach((t, ti) => {
    const info = run(
      `INSERT INTO checklist_templates (name, timing, weekdays, description, sort_order, active, start_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      t.name,
      t.timing,
      t.weekdays,
      t.description,
      ti + 1,
      startDate,
      created,
      created
    );
    const tid = info.lastInsertRowid;
    const itemIds = t.items.map(([text, hint, req], i) =>
      run('INSERT INTO checklist_items (template_id, text, hint, required, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)', tid, text, hint, req, i + 1, created)
        .lastInsertRowid
    );
    const days = t.weekdays.split(',').map(Number);

    // nth: 오늘부터 거꾸로 센 '해야 했던 날' 순번 (요일과 상관없이 늘 비슷한 모양이 나오게)
    let nth = 0;
    for (let back = 0; back <= DAYS_BACK; back++) {
      const date = time.addDays(today, -back);
      if (!days.includes(time.weekday(date))) continue;
      if (back > 0) nth++;
      // 오늘: 오픈은 7개까지만, 마감·주간은 시작 전(기록 없음)
      let upto = t.items.length;
      if (back === 0) {
        if (t.timing !== 'open') continue;
        upto = 7;
      }
      // 빠뜨린 날(기록 없음) 1번, 덜 끝낸 날 1~2번
      if (t.timing === 'close' && (nth === 7 || nth === 19)) continue;
      if (t.timing === 'open' && nth === 16) continue;
      if (t.timing === 'open' && nth === 4) upto = 8; // 필수 하나 빠짐
      if (t.timing === 'close' && nth === 2) upto = 8;

      const runInfo = run('INSERT INTO checklist_runs (template_id, run_date, created_at) VALUES (?, ?, ?)', tid, date, isoAt(date, t.hour, t.minute - 3));
      const runId = runInfo.lastInsertRowid;
      const people = pickers[t.timing] || openers;
      const who = people[Math.floor(rand() * people.length)] || users.admin;
      const helper = people[Math.floor(rand() * people.length)] || who;
      let minute = t.minute + Math.floor(rand() * 10);
      let lastAt = null;
      let lastBy = null;
      t.items.forEach(([text, hint, req], i) => {
        let checkedAt = null;
        let by = null;
        if (i < upto) {
          minute += 1 + Math.floor(rand() * 3);
          checkedAt = isoAt(date, t.hour + Math.floor(minute / 60), minute % 60);
          by = i % 3 === 2 ? helper : who;
          lastAt = checkedAt;
          lastBy = by;
        }
        let note = '';
        if (t.timing === 'open' && nth === 5 && i === 7) note = '손 소독제 1통 남음 — 실장님께 전달';
        if (t.timing === 'close' && nth === 1 && i === 1) note = '3번 체어 석션 흡입력 약함, 필터 확인 필요';
        if (t.timing === 'weekly' && back > 0 && back <= 7 && i === 4) note = '멸균 파우치(중) 2박스 남음';
        if (t.timing === 'open' && back === 0 && i === 2) note = '전날 BI 음성(정상) 확인';
        if (ctx.profile?.industry === 'hanuiwon') {
          if (t.timing === 'open' && nth === 5 && i === 7) note = '장갑 S 잔량 부족, 박서연 선생님께 구매 요청 전달';
          if (t.timing === 'close' && nth === 1 && i === 1) note = '온열기 2번 사용 보류 유지, 업체 방문일 회신 대기';
          if (t.timing === 'weekly' && back > 0 && back <= 7 && i === 4) note = '거즈와 보관 파우치 잔량 확인, 다음 발주에 포함';
          if (t.timing === 'open' && back === 0 && i === 2) note = '온열기 2번 사용 보류 표지 확인, 나머지 장비 이상 표시 없음';
        }
        run(
          `INSERT INTO checklist_checks (run_id, item_id, text, hint, required, sort_order, checked_at, checked_by, checked_by_name, note, note_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          runId,
          itemIds[i],
          text,
          hint,
          req,
          i + 1,
          checkedAt,
          by,
          nameOf(by),
          note,
          note ? nameOf(by || who) : null
        );
      });
      // 필수 항목을 모두 체크했으면 완료 도장
      const reqMissing = t.items.some(([, , req], i) => req && i >= upto);
      if (!reqMissing && lastAt) run('UPDATE checklist_runs SET completed_at = ?, completed_by = ?, completed_by_name = ? WHERE id = ?', lastAt, lastBy, nameOf(lastBy), runId);
    }
  });
}

/** 실제 사용 시작(데모 없이 첫 설정·초기화 후)에 넣는 기본 서식: 오픈·마감·주간 체크리스트 템플릿 (기록 없음) */
function starter(ctx) {
  const created = new Date().toISOString();
  templatesFor(ctx).forEach((t, ti) => {
    const tid = run(
      `INSERT INTO checklist_templates (name, timing, weekdays, description, sort_order, active, start_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      t.name,
      t.timing,
      t.weekdays,
      t.description,
      ti + 1,
      ctx.today,
      created,
      created
    ).lastInsertRowid;
    t.items.forEach(([text, hint, req], i) =>
      run('INSERT INTO checklist_items (template_id, text, hint, required, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)', tid, text, hint, req, i + 1, created)
    );
  });
}

module.exports = { seed, starter, templatesFor };
