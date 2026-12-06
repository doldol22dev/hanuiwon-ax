/*
 * 이 파일이 하는 일: 소통 도우미의 AI 기능 3가지입니다.
 *   comms.script  — 상황(진료시간·주차·예약 변경 등)을 고르면 병원 정보로 전화 응대 스크립트를 만듭니다.
 *   comms.review  — 온라인 리뷰 글·별점·말투를 넣으면 답글 초안 2~3개를 만듭니다. (의료광고·개인정보 주의)
 *                   리뷰 원문은 AI에 보낼 때만 쓰고 DB에는 저장하지 않습니다.
 *   comms.message — 목적만 적으면 {이름} {날짜} 같은 변수가 들어간 안내 문자를 만듭니다. (90바이트 단문 옵션)
 *
 * 키가 없을 때(데모 모드)는 입력과 병원 정보를 반영한 그럴듯한 예시를 돌려줍니다.
 */
const { v } = require('../../core/validate');
const { badRequest } = require('../../core/errors');
const { extractJson } = require('../../ai/service');
const { checkReply, smsBytes, fillVars } = require('./rules');
const time = require('../../core/time');
const { sliceText } = require('../../ai/pii');

const SCRIPT_CATEGORIES = ['진료시간', '주차·오시는 길', '예약 변경·취소', '비용 일반 문의', '보험 일반 안내', '불만 응대', '기타'];
const MESSAGE_CATEGORIES = ['예약 안내', '휴진 안내', '진료 후 일반 안내', '보험·서류 안내', '기타'];
const TONES = ['정중', '따뜻', '간결'];
const VARIABLES = ['이름', '날짜', '시간', '병원명', '전화번호', '주소'];

/** 미리보기·바이트 계산에 쓰는 예시 값 (날짜는 내일 날짜로) — 화면도 /api/comms/meta 로 같은 값을 받아 씀 */
function sampleValues(clinic) {
  const tomorrow = time.addDays(time.today(), 1);
  const [, m, d] = tomorrow.split('-').map(Number);
  const wd = '일월화수목금토'[time.weekday(tomorrow)];
  return { 이름: '김하늘', 날짜: `${m}월 ${d}일(${wd})`, 시간: '오후 2시 30분', 병원명: clinic?.name || '병원', 전화번호: clinic?.phone || '(대표번호 확인 필요)', 주소: clinic?.address || '' };
}

/** AI에게 알려 줄 병원 정보 (비어 있는 칸은 "확인 필요"로) */
function clinicFacts(c) {
  const f = (label, val) => `- ${label}: ${val && String(val).trim() ? val : '(등록 안 됨 — 확인 필요)'}`;
  return [
    f('병원명', c.name),
    f('대표 전화', c.phone),
    f('주소', c.address),
    f('진료시간', c.hours),
    f('주차', c.parking),
    f('오시는 길', c.directions),
    f('보험 관련 일반 안내', c.insuranceNote),
    c.extra ? f('기타 안내', c.extra) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** "제목: ..." 으로 시작하는 결과를 { title, body } 로 나누기 */
function splitTitle(text) {
  const m = String(text || '').match(/^\s*제목\s*[:：]\s*(.+)\s*\n([\s\S]*)$/);
  if (!m) return { title: '', body: String(text || '').trim() };
  return { title: m[1].trim().replace(/^\*+|\*+$/g, '').slice(0, 80), body: m[2].trim() };
}

function guessScriptCategory(s) {
  const t = String(s || '');
  if (/불만|불친절|화가|항의|컴플레인|민원|대기.*길|오래 기다/.test(t)) return '불만 응대';
  if (/주차|오시는|위치|길|찾아/.test(t)) return '주차·오시는 길';
  if (/예약.*(변경|취소|미루|당기)|변경|취소/.test(t)) return '예약 변경·취소';
  if (/보험|실비|건강보험|급여/.test(t)) return '보험 일반 안내';
  if (/비용|가격|얼마|금액|견적/.test(t)) return '비용 일반 문의';
  if (/진료\s?시간|몇 시|영업|휴진|점심|토요일|일요일|공휴일/.test(t)) return '진료시간';
  return SCRIPT_CATEGORIES.includes(t) ? t : '기타';
}

// ---------------- 전화 응대 스크립트 데모 ----------------
function demoScript(input, clinic) {
  const cat = input.categoryId
    ? require('../catalogs/store').describe('comms.script', input.categoryId).semanticKey
    : (SCRIPT_CATEGORIES.includes(input.situation) ? input.situation : guessScriptCategory(input.situation));
  const name = clinic.name || '저희 병원';
  const phone = clinic.phone || '(대표번호 확인 필요)';
  const hours = clinic.hours || '(진료시간 확인 필요)';
  const greet = `"감사합니다, ${name} 데스크 {담당자}입니다. 무엇을 도와드릴까요?"`;
  const close = `"더 궁금하신 점 있으시면 언제든 ${phone}로 연락 주세요. 감사합니다."`;
  const notes = input.notes ? `\n\n## 전달받은 안내 사항\n${input.notes}\n\n(위 메모의 조건을 우선하며, 다른 조건은 담당자에게 확인합니다.)` : '';
  const S = {
    진료시간: {
      title: '진료시간 문의 응대',
      body: [`"등록된 진료시간 안내는 ${hours}입니다."`, '"점심 전화 응대와 예약 대기 조건은 아래 안내 사항을 확인해 주세요. 미등록 조건은 담당자에게 확인하겠습니다."'],
      qa: [['토요일에도 진료하나요?', `진료시간표(${hours}) 기준으로 안내합니다. 공휴일은 별도 공지를 확인해 드립니다.`], ['지금 바로 가도 되나요?', '"오늘 예약 상황을 확인해 보겠습니다. 잠시만 기다려 주세요." → 예약표 확인 후 가능한 시간 안내']],
    },
    '주차·오시는 길': {
      title: '주차·오시는 길 안내',
      body: [`"저희는 ${clinic.address || '(주소 확인 필요)'}에 있습니다."`, `"${clinic.directions || '(오시는 길 확인 필요)'}"`, `"주차는 ${clinic.parking || '(주차 안내 확인 필요)'}"`],
      qa: [['주차비가 있나요?', `"${clinic.parking || '주차 지원 여부는 확인 후 안내드리겠습니다.'}" — 등록 방법은 데스크에서 안내`], ['대중교통으로 가려면요?', `"${clinic.directions || '가까운 역·정류장을 확인 후 안내드리겠습니다.'}"`]],
    },
    '예약 변경·취소': {
      title: '예약 변경·취소 응대',
      body: ['"예약 변경 요청을 확인하겠습니다."', '(예약 프로그램에서 확인 — 이 화면에는 개인정보를 적지 않습니다)', '"가능한 일정과 변경·취소 조건을 담당자에게 확인한 뒤 안내하겠습니다."'],
      qa: [['당일 취소해도 되나요?', '"병원의 취소 조건을 확인한 뒤 안내하겠습니다."'], ['안내 문자가 오나요?', '"문자 발송 여부는 담당자 확인이 필요합니다."']],
    },
    '비용 일반 문의': {
      title: '비용 일반 문의 응대',
      body: ['"개별 비용은 담당자의 확인이 필요합니다."', '"진료 후 상담 때 확인된 비용을 안내받아 주세요."'],
      qa: [['대략이라도 알 수 없나요?', '"정확하지 않은 금액을 말씀드리면 오히려 혼란을 드릴 수 있어서, 진료 후 상담에서 정확히 안내드리고 있습니다."'], ['카드 할부 되나요?', '"결제 방법은 데스크에서 안내해 드립니다." (원내 결제 규정 확인 필요)']],
    },
    '보험 일반 안내': {
      title: '보험 일반 안내',
      body: [`"${clinic.insuranceNote || '보험 적용 여부는 담당자 확인 필요'}"`, '"개인별 적용 여부·비용·서류 조건은 담당자에게 확인하겠습니다."'],
      qa: [['보험 적용이 되나요?', '"등록된 일반 안내 외의 개인별 조건은 담당자 확인이 필요합니다."'], ['서류는 언제 받을 수 있나요?', '"발급 가능 서류와 시점은 담당자에게 확인하겠습니다."']],
    },
    '불만 응대': {
      title: '불만·항의 전화 응대',
      body: ['"불편하셨던 내용을 듣겠습니다."', '(끝까지 듣고 확인되지 않은 원인이나 보상을 단정하지 않기)', '"담당자에게 전달하고 연락 가능한 시점을 확인하겠습니다."'],
      qa: [['원장 바꿔 주세요.', '"연결 가능 여부를 확인하겠습니다."'], ['환불해 주세요.', '"제가 바로 결정드리기 어려운 부분이라 담당자에게 확인하겠습니다."']],
      tip: '- 사과는 "불편을 드린 점"에 대해 하고, 잘잘못을 전화로 단정하지 않습니다.\n- 진료 내용은 전화로 자세히 다루지 말고 내원 상담을 권합니다.',
    },
    기타: {
      title: '기타 문의 응대',
      body: [`"말씀하신 내용 확인해 보겠습니다. 잠시만 기다려 주세요."`, '"정확한 안내를 위해 확인 후 다시 연락드려도 괜찮으실까요?"'],
      qa: [['언제 연락 주시나요?', '"연락 가능한 시점은 담당자에게 확인하겠습니다."']],
    },
  };
  const s = S[cat] || S.기타;
  return [
    `제목: ${s.title}`,
    '',
    '## 1. 인사',
    greet,
    '',
    '## 2. 안내',
    `문의 상황: ${input.situation}`,
    ...s.body.map((l) => `- ${l}`),
    '',
    '## 3. 마무리',
    close,
    '',
    '## 예상 질문과 답',
    ...s.qa.flatMap(([q, a]) => [`**Q. ${q}**`, `A. ${a}`, '']),
    s.tip ? `## 응대 요령\n${s.tip}` : '',
    notes,
    '',
    '(데모 모드 예시입니다. AI 키를 넣으면 실제 AI가 상황에 맞게 작성합니다.)',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------- 리뷰 답글 데모 ----------------
function demoReplies(input, clinic) {
  const r = input.review;
  const name = clinic.name || '저희 병원';
  const phone = clinic.phone || '대표번호';
  const pos = input.rating >= 4;
  const neg = input.rating <= 2;
  // 리뷰에 나온 "서비스" 측면만 짚음 (진료 내용은 절대 언급하지 않음)
  const aspects = [];
  if (/친절|상냥|다정/.test(r)) aspects.push(pos ? '친절하게 느끼셨다니' : '응대');
  if (/설명|자세/.test(r)) aspects.push(pos ? '설명이 도움이 되셨다니' : '설명');
  if (/대기|기다|오래|늦/.test(r)) aspects.push(pos ? '대기 시간까지 살펴 주셔서' : '대기 시간');
  if (/깨끗|청결|위생/.test(r)) aspects.push(pos ? '청결한 공간으로 봐 주셔서' : '청결');
  if (/주차/.test(r)) aspects.push(pos ? '주차까지 편하셨다니' : '주차 안내');
  if (/전화|예약/.test(r)) aspects.push(pos ? '예약 안내가 편하셨다니' : '전화·예약 안내');
  const a0 = aspects[0];
  let replies;
  if (pos) {
    replies = [
      { label: '정중한 감사', text: `소중한 후기 남겨 주셔서 진심으로 감사드립니다.${a0 ? ` ${a0} 저희 모두 큰 힘이 됩니다.` : ' 따뜻한 말씀에 저희 모두 큰 힘을 얻습니다.'} 앞으로도 편안한 공간이 될 수 있도록 늘 정성을 다하겠습니다. 감사합니다.` },
      { label: '따뜻한 인사', text: `따뜻한 말씀 정말 감사합니다 :)${a0 ? ` ${a0} 저희도 기쁩니다.` : ''} 남겨 주신 글은 직원들과 함께 읽으며 다시 한번 마음을 다잡았습니다. 늘 건강하시고 좋은 일만 가득하시길 바랍니다.` },
      { label: '짧고 간결', text: `좋은 말씀 감사합니다. 앞으로도 한결같은 모습으로 노력하겠습니다. - ${name} 드림` },
    ];
  } else if (neg) {
    const issue = aspects.length ? aspects.slice(0, 2).join('과 ') : '말씀하신 부분';
    replies = [
      { label: '정중한 사과', text: `소중한 의견 남겨 주셔서 감사합니다. ${issue}에 불편을 느끼셨다니 진심으로 죄송합니다. 말씀해 주신 내용은 직원들과 함께 공유하고 개선하겠습니다. 자세한 말씀을 직접 듣고 싶으니 괜찮으시다면 ${phone}로 연락 주시면 성심껏 듣겠습니다.` },
      { label: '공감과 개선 약속', text: `먼저 불편한 마음이 드셨던 점 사과드립니다. 남겨 주신 글을 읽고 저희가 놓친 부분을 다시 돌아보게 되었습니다. ${issue}에 대해서는 바로 내부 점검을 하겠습니다. 더 나은 모습으로 보답할 수 있도록 노력하겠습니다.` },
      { label: '짧고 간결', text: `불편을 드려 죄송합니다. 말씀하신 부분은 꼭 개선하겠습니다. 편하실 때 ${phone}로 연락 주시면 직접 듣겠습니다.` },
    ];
  } else {
    replies = [
      { label: '정중한 감사', text: `귀한 시간 내어 의견 남겨 주셔서 감사합니다.${aspects.length ? ` 말씀해 주신 ${aspects.join(', ')} 부분은 더 신경 쓰겠습니다.` : ' 아쉬우셨던 부분은 더 신경 쓰겠습니다.'} 다음에는 더 만족스러운 경험이 되도록 노력하겠습니다.` },
      { label: '따뜻한 인사', text: `솔직한 의견 감사합니다. 좋았던 점은 지키고, 아쉬웠던 점은 꼭 고쳐 나가겠습니다. 늘 건강하시길 바랍니다.` },
      { label: '짧고 간결', text: `의견 감사합니다. 더 나아지도록 노력하겠습니다.` },
    ];
  }
  // 말투 선택에 맞춰 순서를 바꿔 고른 말투가 먼저 보이게
  const order = { 정중: [0, 1, 2], 따뜻: [1, 0, 2], 간결: [2, 0, 1] }[input.tone] || [0, 1, 2];
  return order.map((i) => replies[i]);
}

/** 답글 결과 해석: JSON이면 그대로, 아니면 "1안/---" 등으로 나눔. 각 답글에 주의 표현 검사 결과를 붙임 */
function parseReplies(text) {
  let replies = [];
  try {
    const j = extractJson(text);
    const arr = Array.isArray(j) ? j : j && (j.replies || j.drafts || j.items);
    if (Array.isArray(arr)) {
      replies = arr
        .map((x, i) => (typeof x === 'string' ? { label: `${i + 1}안`, text: x } : { label: String(x.label || x.title || x.tone || `${i + 1}안`), text: String(x.text || x.reply || x.body || '') }))
        .filter((x) => x.text.trim());
    }
  } catch {
    replies = [];
  }
  if (!replies.length) {
    replies = String(text || '')
      .split(/\n\s*(?:---+|#{1,3}\s*\d\s*안?.*|\*\*\s*\d\s*안.*\*\*|\d\s*안\s*[:：)].*)\s*\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 5)
      .slice(0, 3)
      .map((t, i) => ({ label: `${i + 1}안`, text: t }));
  }
  return {
    replies: replies.slice(0, 3).map((r) => ({ label: r.label.slice(0, 30), text: r.text.trim(), check: checkReply(r.text) })),
  };
}

// ---------------- 안내 문자 데모 ----------------
function demoMessage(input, clinic) {
  const purpose = String(input.purpose || input.text || '');
  const kind = /휴진|휴무|쉽니다|쉬는/.test(purpose)
    ? 'off'
    : /예약|내원|방문 일정/.test(purpose)
      ? 'appt'
      : /스케일링|보험|서류|영수증|실비|실손/.test(purpose)
        ? 'ins'
        : /주차|오시는|위치/.test(purpose)
          ? 'park'
          : /주의|진료 후|치료 후|관리/.test(purpose)
            ? 'after'
            : 'etc';
  const sample = sampleValues(clinic);
  const fits = (s) => smsBytes(fillVars(s, sample)) <= 90;
  if (input.short) {
    const SHORT = {
      off: '[{병원명}] {날짜} 휴진 안내. 운영 일정 문의: {전화번호}',
      appt: '[{병원명}] {이름}님 {날짜} {시간} 예약입니다. 변경: {전화번호}',
      ins: '[{병원명}] 보험·서류 관련 안내는 내원 시 데스크에서 도와드립니다.',
      park: '[{병원명}] 주차 조건 확인 후 방문해 주세요. 문의: {전화번호}',
      after: '[{병원명}] 오늘 진료 후 불편하시면 {전화번호}로 연락 주세요.',
      etc: '[{병원명}] 안내드립니다. 자세한 내용은 {전화번호}로 문의 주세요.',
    };
    let body = SHORT[kind];
    // 기존 문구를 줄이는 경우: 핵심 문장 하나를 살려 90바이트 안에 맞춤
    if (input.text && kind === 'etc') {
      const core = String(input.text)
        .replace(/\[\[DXP:[a-f0-9]{48}:(?:NAME|CHART):[1-9]\d*\]\]|\[[^\]]*\]/g, (s) => s.startsWith('[[DXP:') ? s : '')
        .split(/(?<=[.!?。])\s+|\n+/)
        .map((s) => s.trim())
        .filter((s) => s && !/안녕하세요|감사합니다/.test(s))[0];
      if (core) {
        let c = core;
        while (c.length > 4 && !fits(`[{병원명}] ${c}`)) c = sliceText(c, -1);
        if (c.length > 4) body = `[{병원명}] ${c.replace(/[,\s]+$/, '')}${/[.!?]$/.test(c) ? '' : '.'}`;
      }
    }
    while (!fits(body) && body.length > 10) body = sliceText(body, -1);
    return `제목: ${{ off: '휴진 안내(단문)', appt: '예약 안내(단문)', ins: '보험·서류 안내(단문)', park: '주차 안내(단문)', after: '진료 후 안내(단문)', etc: '안내(단문)' }[kind]}\n\n${body}`;
  }
  const title = { off: '휴진 안내', appt: '예약 안내', ins: '보험·서류 일반 안내', park: '주차 안내', after: '진료 후 일반 안내', etc: '안내 문자' }[kind];
  const body = `[{병원명}] ${title}\n\n${input.text || purpose}\n\n${kind === 'park' ? `등록된 주차 안내: ${clinic.parking || '확인 필요'}\n` : ''}미등록 일정·비용·발급·주차 조건은 담당자 확인 필요\n문의: {전화번호}`;
  // 본문은 그대로 템플릿에 들어가므로 "데모 예시" 같은 꼬리말은 붙이지 않음 (화면에 데모 배지가 따로 보임)
  return `제목: ${title}\n\n${body}`;
}

const aiFeatures = [
  {
    key: 'comms.script',
    label: '전화 응대 스크립트',
    group: '데스크',
    tier: 'fast',
    maxTokens: 1400,
    input: v.object({
      situation: v.string({ min: 2, max: 100, label: '상황' }),
      categoryId: v.string({ max: 200, optional: true, label: '분류' }),
      notes: v.string({ max: 1000, optional: true, default: '', label: '추가 메모' }),
    }),
    build(input, ctx) {
      if (input.categoryId) require('../catalogs/store').resolve('comms.script', { id: input.categoryId });
      return {
        prompt: [
          '병원 데스크 직원이 전화 받을 때 읽을 수 있는 응대 스크립트를 써 주세요.',
          `상황: ${input.situation}`,
          input.notes ? `추가 메모: ${input.notes}` : '',
          '- 상황과 메모의 전체 조건을 반영하고 점심 전화·대기·취소·서류 발급·주차·문자 발송 정책을 새로 만들지 마세요.',
          '',
          '[병원 정보 — 이 정보만 사실로 쓰고, 없는 정보는 "확인 필요"로 표시]',
          clinicFacts(ctx.clinic),
          '',
          '형식:',
          '첫 줄: "제목: (20자 이내)"',
          '## 1. 인사 / ## 2. 안내 / ## 3. 마무리 / ## 예상 질문과 답 (Q/A 2~4개)',
          '- 실제 말할 문장은 큰따옴표로, 행동 지시는 괄호로.',
          '- 개별 진료비 금액은 말하지 않고 "진료 후 상담 때 정확히 안내"로 안내합니다.',
          '- 보험은 일반적인 기준만 말하고, 개인별 적용 여부는 진료 후 안내한다고 합니다.',
          '- 환자 이름·연락처·진료 내용을 적는 칸이나 질문은 만들지 않습니다.',
          '- 효과 보장·과장·다른 병원 비교 표현 금지.',
        ]
          .filter((l) => l !== '')
          .join('\n'),
      };
    },
    demo(input, ctx) {
      return demoScript(input, ctx.clinic || {});
    },
    parse(text) {
      const r = splitTitle(text);
      return { ...r, category: guessScriptCategory(r.title + ' ' + r.body.slice(0, 80)) };
    },
  },
  {
    key: 'comms.review',
    label: '온라인 리뷰 답글 초안',
    group: '데스크',
    tier: 'fast',
    maxTokens: 1200,
    input: v.object({
      review: v.string({ min: 2, max: 2000, label: '리뷰 내용' }),
      rating: v.int({ min: 1, max: 5, label: '별점' }),
      tone: v.enum(TONES, { optional: true, default: '정중', label: '말투' }),
    }),
    build(input, ctx) {
      return {
        system: [
          ctx.baseSystem,
          '',
          '리뷰 답글 추가 원칙 (반드시 지킴):',
          '- 공개된 글이므로 작성자가 우리 병원 환자였는지 확인하거나 암시하지 않습니다. ("내원해 주셔서", "치료받으신" 금지)',
          '- 리뷰에 개별 진료·처치 이름이 있어도 답글에는 절대 쓰지 않습니다.',
          '- 치료 결과·통증 없음·효과를 약속하지 않습니다. "최고/최초/유일/100%/완치/무통" 금지.',
          '- 다른 병원과 비교하지 않고, 할인·이벤트·후기 보상을 언급하지 않습니다.',
          '- 불만 리뷰는 변명하지 않고 공감·사과 후 대표번호로 직접 연락을 권합니다.',
        ].join('\n'),
        prompt: [
          `아래 온라인 리뷰에 달 답글 초안 3개를 "${input.tone}" 말투 위주로 써 주세요. (별점 ${input.rating}점 / 5점)`,
          `대표번호: ${ctx.clinic?.phone || '(대표번호)'}`,
          '각 답글은 2~4문장, 서로 느낌이 다르게.',
          '아래 형식의 JSON 코드 블록 하나만 답합니다.',
          '```json',
          '{"replies": [{"label": "정중한 감사", "text": "답글"}]}',
          '```',
          '',
          '[리뷰]',
          input.review,
        ].join('\n'),
      };
    },
    demo(input, ctx) {
      return '```json\n' + JSON.stringify({ replies: demoReplies(input, ctx.clinic || {}) }, null, 2) + '\n```';
    },
    parse: parseReplies,
  },
  {
    key: 'comms.message',
    label: '안내 문자 문구',
    group: '데스크',
    tier: 'fast',
    maxTokens: 800,
    input: v.object({
      purpose: v.string({ max: 500, optional: true, default: '', label: '목적' }),
      text: v.string({ max: 2000, optional: true, default: '', label: '기존 문구' }),
      short: v.bool(),
    }),
    build(input, ctx) {
      if (!input.purpose && !input.text) throw badRequest('목적: 어떤 안내 문자인지 적어 주세요.', { field: 'purpose' });
      return {
        prompt: [
          input.text ? '아래 기존 안내 문자를 다듬어 주세요.' : '병원에서 보낼 안내 문자(또는 안내문) 문구를 써 주세요.',
          input.purpose ? `목적: ${input.purpose}` : '',
          `병원명: ${ctx.clinic?.name || '(병원명)'}`,
          '',
          `- 바뀌는 값은 변수로 둡니다: ${VARIABLES.map((x) => `{${x}}`).join(' ')} (환자 실명·연락처를 직접 쓰지 않음)`,
          '- 맨 앞에 [{병원명}] 을 붙입니다.',
          input.short
            ? '- 반드시 90바이트(한글 약 40자) 이하의 단문 한두 문장으로. 인사말·이모지 생략.'
            : '- 2000바이트 이하. 인사 → 핵심 안내 → 문의처 순서로 짧은 줄 여러 개.',
          '- 개인의 진료 내용은 쓰지 않고 누구에게나 보낼 수 있는 일반 문구로.',
          '- 의료광고 규정 준수(효과 보장·할인 유인 금지).',
          '형식: 첫 줄 "제목: (15자 이내)", 빈 줄 다음에 문자 본문만.',
          input.text ? `\n[기존 문구]\n${input.text}` : '',
        ]
          .filter((l) => l !== '')
          .join('\n'),
      };
    },
    demo(input, ctx) {
      return demoMessage(input, ctx.clinic || {});
    },
    parse(text) {
      const r = splitTitle(text);
      return { ...r, bytes: smsBytes(r.body) };
    },
  },
];

module.exports = { aiFeatures, SCRIPT_CATEGORIES, MESSAGE_CATEGORIES, TONES, VARIABLES, sampleValues, parseReplies, demoMessage };
