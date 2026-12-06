/*
 * 이 파일은 회의에서 말한 기한과 사람이 고른 날짜를 따로 보존합니다.
 * 이미 저장한 계산 결과는 다시 계산하지 않고, 새 추출만 당시 정책으로 해석합니다.
 */
const time = require('../../core/time');
const { badRequest } = require('../../core/errors');
const { sliceText } = require('../../ai/pii');

const DUE_KINDS = ['date', 'undecided', 'asap', 'today', 'this_week', 'this_month'];
const KEYS = ['task', 'owner', 'done', 'dueKind', 'dueText', 'baseDate', 'timeZone', 'policyVersion', 'calculatedDate', 'manualDate', 'due'];
const TUPLE = ['baseDate', 'timeZone', 'policyVersion', 'calculatedDate', 'manualDate'];
const LABELS = { date: '날짜', undecided: '미정', asap: '가능한 빨리', today: '오늘', this_week: '이번 주', this_month: '이번 달' };

function seoulToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** 지원하지 않는 표현은 원문 그대로 미정으로 남깁니다. */
function expression(text, baseDate) {
  const s = text.replace(/\s+/g, '').replace(/까지$/, '');
  if (s === '오늘') return { kind: 'today', date: baseDate };
  if (/^(ASAP|가능한빨리|최대한빨리)$/i.test(s)) return { kind: 'asap', date: null };
  if (s === '이번주') return { kind: 'this_week', date: null };
  if (/^(이번달|월말)$/.test(s)) return { kind: 'this_month', date: null };
  let date = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  const md = s.match(/^(\d{1,2})(?:[/.]|월)(\d{1,2})일?$/);
  if (md) {
    const year = Number(baseDate.slice(0, 4));
    // 연도 없는 기한은 과거로 넣지 않습니다. 윤년의 최대 간격은 세기 경계에서 8년입니다.
    for (let y = year; y <= Math.min(year + 8, 9999); y++) {
      const candidate = `${y}-${time.pad(+md[1])}-${time.pad(+md[2])}`;
      if (candidate >= baseDate && time.isValidDate(candidate)) { date = candidate; break; }
    }
  }
  return date && time.isValidDate(date) ? { kind: 'date', date } : { kind: 'undecided', date: null };
}

function normalizeDue(item, { baseDate = seoulToday(), policy = null } = {}) {
  const fail = () => { throw badRequest('기한 정보가 올바르지 않습니다. 종류와 날짜를 다시 확인해 주세요.'); };
  if (!item || typeof item !== 'object' || Array.isArray(item) || !time.isValidDate(baseDate)) fail();
  const canonical = TUPLE.some(k => k in item);
  const legacy = !('dueKind' in item);
  if (canonical) {
    if (!TUPLE.every(k => k in item) || !DUE_KINDS.includes(item.dueKind) || typeof item.dueText !== 'string' ||
        !time.isValidDate(item.baseDate) || item.timeZone !== 'Asia/Seoul' ||
        !(item.policyVersion === null || Number.isInteger(item.policyVersion) && item.policyVersion > 0) ||
        ![item.calculatedDate, item.manualDate].every(d => d === null || time.isValidDate(d)) ||
        item.dueText.length > 8000) fail();
    if (['undecided', 'asap'].includes(item.dueKind) && item.calculatedDate !== null) fail();
    if (item.dueKind === 'date' && !item.calculatedDate) fail();
    if (item.dueKind === 'today' && item.calculatedDate && item.calculatedDate !== item.baseDate) fail();
    if (['date', 'today', 'undecided', 'asap'].includes(item.dueKind) && item.policyVersion !== null) fail();
    if (['this_week', 'this_month'].includes(item.dueKind) && !!item.calculatedDate !== !!item.policyVersion) fail();
    const due = item.manualDate ?? item.calculatedDate ?? '';
    if ('due' in item && (item.due || '') !== due) fail();
    return Object.fromEntries([...TUPLE, 'dueKind', 'dueText'].map(k => [k, item[k]]).concat([['due', due]]));
  }
  const dueText = legacy ? (item.due || '') : item.dueText;
  if (typeof dueText !== 'string' || dueText.length > 8000) fail();
  if (legacy && dueText && /^\d{4}-/.test(dueText) && !time.isValidDate(dueText)) fail();
  const found = expression(dueText, baseDate);
  const kind = legacy ? found.kind : item.dueKind;
  if (!DUE_KINDS.includes(kind) || (!legacy && kind !== found.kind)) fail();
  let calculatedDate = legacy ? (time.isValidDate(dueText) ? dueText : null) : found.date;
  let policyVersion = null;
  if (!legacy && policy && Number.isInteger(policy.version) && policy.version > 0) {
    if (kind === 'this_week' && Number.isInteger(policy.weekEndsOn) && policy.weekEndsOn >= 0 && policy.weekEndsOn <= 6) {
      calculatedDate = time.addDays(baseDate, (policy.weekEndsOn - time.weekday(baseDate) + 7) % 7);
      policyVersion = policy.version;
    }
    if (kind === 'this_month' && policy.monthEnd === 'calendar') {
      calculatedDate = `${baseDate.slice(0, 7)}-${time.pad(time.daysInMonth(baseDate.slice(0, 7)))}`;
      policyVersion = policy.version;
    }
  }
  return { dueKind: kind, dueText, baseDate, timeZone: 'Asia/Seoul', policyVersion, calculatedDate, manualDate: null, due: calculatedDate || '' };
}

function sameAction(a, b) {
  return KEYS.every(k => a[k] === b[k]);
}

/** AI에는 계산 칸을 허용하지 않습니다. 확장 최상위 필드는 공통 보안 검사를 위해 유지합니다. */
function validateMinutesWire(data, { transport = true } = {}) {
  const object = x => x && typeof x === 'object' && !Array.isArray(x);
  // 전송 토큰은 기존 보호 단위로 셉니다. 요청 소속·손상 검사는 공통 guard가 맡습니다.
  const str = (x, max) => typeof x === 'string' && (transport ? sliceText(x, max) === x : x.length <= max);
  return !!(object(data) && str(data.summary, 3000) && Array.isArray(data.decisions) && data.decisions.length <= 30 &&
    data.decisions.every(x => str(x, 3000)) && Array.isArray(data.actionItems) && data.actionItems.length <= 50 &&
    data.actionItems.every(x => object(x) && Object.keys(x).length === 4 &&
      ['task', 'owner', 'dueKind', 'dueText'].every(k => k in x) &&
      str(x.task, 300) && !!x.task.trim() && str(x.owner, 30) && DUE_KINDS.includes(x.dueKind) && str(x.dueText, 8000)));
}

/** 공통 AI 서비스가 전체 검사와 한 번 복원을 마친 뒤 원래 snapshot으로 한 번 호출합니다. */
function normalizeMinutesOutput(data, input, ctx) {
  if (!validateMinutesWire(data, { transport: false })) throw badRequest('회의록 AI 결과 형식이 올바르지 않습니다.');
  const baseDate = input.date || ctx.today || seoulToday();
  const policy = ctx.clinic?.minutesDue || null;
  return { ...data, actionItems: data.actionItems.map(x => {
    if (x.dueText && !input.notes.includes(x.dueText)) throw badRequest('기한의 원표현을 회의 메모에서 찾을 수 없습니다.');
    // 공급자가 명시 날짜를 미정으로 분류해도 검증된 원표현은 같은 규칙으로 해석합니다.
    const dueKind = x.dueKind === 'undecided' && expression(x.dueText, baseDate).kind === 'date' ? 'date' : x.dueKind;
    return { ...x, done: false, ...normalizeDue({ ...x, dueKind }, { baseDate, policy }) };
  }) };
}

function dueLabel(item) {
  const status = item.manualDate ? `수동 날짜 ${item.manualDate}` : item.calculatedDate ? `계산 날짜 ${item.calculatedDate}` :
    ['this_week', 'this_month'].includes(item.dueKind) ? '기준 미설정' : '날짜 미정';
  return `${item.dueText || LABELS[item.dueKind] || '미정'} · ${status}`;
}

module.exports = { DUE_KINDS, normalizeDue, sameAction, validateMinutesWire, normalizeMinutesOutput, seoulToday, dueLabel, expression };
