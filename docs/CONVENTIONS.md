# 개발 규칙 (CONVENTIONS)

> 모듈을 새로 만들거나 고칠 때 지키는 공통 규칙입니다. 사람이든 Claude Code든 이 문서를 먼저 읽고 작업하세요.
> **본보기 모듈은 "공지·인수인계"**입니다: 서버 `server/modules/board/index.js`, 화면 `public/js/pages/board.js`, 테스트 `tests/board.test.js`.

## 0. 절대 원칙
1. **환자 마스터·임상 기록을 만들지 않는다.** 한의원 운영형의 제한된 예외는 인수인계 운영 메모(`posts.kind='handover'`)와 회의록(`documents.type='minutes'`)의 이름·차트번호 원문 보관이다. 기존 본문에서 원래 표기·선행 0·공백을 보존하며, 전송용 치환 실패가 저장 원문을 바꾸지 않는다. 기존 제어 문자 정리는 유지한다.
   일반 문서·공지·등록 지식·첨부·멸균 기록 등으로 예외를 확대하지 않는다. 환자 마스터·진료/처방·환자별 보험서류·탕전 추적 칸은 만들지 않는다. 리뷰 원문·AI 질문은 DB에 저장하지 않는다. 다른 자료의 기존 차단 규칙을 풀지 않는다.
   개발·시험에는 가짜 자료만 쓴다. 실제 자료 투입은 별도 설치·보관·위탁 조건 확인 전 허용되지 않는다. 서식함에는 빈 공용 양식만 올리고 급여자료·환자별 보험서류·처방전·탕전 라벨은 올리지 않는다. 파일 내용을 자동으로 모두 판별한다는 뜻이 아니다.
2. 직원 정보는 최소한으로 다룬다. H011(2026-10-30)에 따라 직원관리에서 이름·직종·입사일·개인 연락처·주소·생년월일을 대표원장(admin)만 조회·수정한다. 다른 화면/API에 연락처·주소·생년월일을 노출하지 않으며 주민번호 칸은 만들지 않는다. 비상연락망은 이름·직종·개인 번호만 담는다. H012의 교육 증빙은 공용 서식함과 분리하고 본인·대표원장·실장만 파일을 조회한다. 신분증·건강검진·보관 기간 자동 규칙은 범위 밖이다.
3. 모든 파일 맨 위에 **"이 파일이 하는 일"을 한국어로** 적는다. 주요 함수와 복잡한 부분에는 비개발자도 따라갈 수 있는 쉬운 한국어 주석.
4. 화면에 보이는 모든 글자와 오류 안내는 **쉬운 한국어**.
5. SQL에는 항상 `?` 또는 `:이름` 자리표시자를 쓴다. 사용자 입력을 SQL 문자열에 이어 붙이지 않는다(정렬 기준 등은 허용 목록에서 고른다).
6. 화면에서 HTML 문자열을 `innerHTML`로 넣지 않는다. 글은 htm 템플릿(자동 이스케이프)이나 `Markdown` 컴포넌트로만 표시한다.
7. 테스트를 통과시키려고 테스트를 약하게 고치지 않는다.

## 1. 서버 모듈 구조
`server/modules/<이름>/index.js` 하나가 모듈 하나. 파일이 길어지면 같은 폴더에 `routes.js`, `ai.js`, `seed.js` 등으로 나눠도 된다.

```js
module.exports = {
  name: 'inventory',          // API 주소: /api/inventory/...
  migrations: [{ id: 'inventory_001', up: `CREATE TABLE ...` }], // id는 '<모듈>_001' 형식, 이미 배포된 것은 고치지 말고 새 id 추가
  register(router) {},        // router에는 이미 로그인 필수가 걸려 있음. 권한은 requireRole('manager') 등으로 추가
  aiFeatures: [],             // AI 기능 (아래 4절)
  seed(ctx) {},               // 데모 데이터. ctx = { users: { admin, manager, hyg1, hyg2, hyg3, nurse, desk }, today, staffIds }
  starter(ctx) {},            // (선택) 실사용 기본 서식: 데모 없이 첫 설정할 때와 초기화 직후에 실행. ctx.users 에는 admin 만 있음
  resetTables: ['자식표', '부모표'], // "초기화" 때 지울 표 (지우는 순서: 참조하는 표 먼저)
  dashboard(user) {},         // 대시보드 조각 (아래 3절)
};
```

### 공통 도구 (server/core)
| 파일 | 쓰는 법 |
|---|---|
| `db.js` | `all(sql, ...값)`, `get(...)`, `run(...)` → `{changes, lastInsertRowid}`, `tx(() => {...})` 묶음 처리, `where([[조건 && 'a = :a'], ...])`. 이름 붙은 값 객체를 넘기면 SQL에 없는 이름은 자동으로 무시됨. true/false는 1/0으로 저장됨 |
| `validate.js` | `v.object({ name: v.string({min:1,max:100,label:'품목명'}), qty: v.int({min:0}), date: v.date({optional:true}) }).parse(req.body)` → 잘못되면 400 + 한국어 안내. 수정용은 `.partial().parse()`. `idParam(req.params.id)` |
| `errors.js` | `throw notFound('품목')`, `throw forbidden()`, `throw badRequest('안내 문장')`, `new HttpError(409, '...')` |
| `audit.js` | 저장·수정·삭제마다 `audit(req, 'create'|'update'|'delete'|..., '표이름', id, '사람이 읽을 한 줄')` |
| `auth.js` | `requireRole('manager')` 미들웨어, `hasRole(req.user, 'manager')`, AI의 `assertFeatureAccess(feature, user)` |
| `time.js` | `today()`, `addDays(s,n)`, `addMonths(s,n)`, `diffDays(a,b)`, `thisMonth()`, `daysInMonth(ym)`, `nowIso()`, `isValidDate()`, `weekday()` |
| `csv.js` | `toCsv(columns, rows)` (엑셀용 BOM 포함), `parseCsvObjects(text, aliases)`, `sendCsv(res, '파일명.csv', csv)` |
| `settings.js` | `getSetting('clinic')` 병원 정보 |

- 권한: admin(원장·관리자) > manager(실장) > staff(직원). `req.user = { id, name, role, level, ... }`
- 서식 올리기·수정·삭제는 실장 이상(과거 올린 직원도 예외 없음), 조회·미리보기·내려받기는 기존 로그인 역할 유지. 회의 할 일·온보딩 공동 체크를 담당자 전용으로 바꾸지 않는다.
- 운영 원문이 있는 경로의 감사 로그는 제목·본문·할 일·파일명을 복사하지 않고 행위·대상 ID·건수만 남긴다. 기존 감사 기록을 일괄 삭제하거나 원문 백업을 치환본으로 바꾸지 않는다.
- 응답은 JSON. 목록은 `{ rows, total, page, size }` 또는 배열. 날짜는 'YYYY-MM-DD', 시각은 ISO 문자열. 금액은 원 단위 정수.
- 표·칸 이름은 snake_case, 화면으로 보내는 JSON은 camelCase로 바꿔서(`toView()` 함수) 보낸다.
- 시각 칸 `created_at`, `updated_at` 은 `time.nowIso()`.
- 삭제가 다른 기록에 영향을 주면 `ON DELETE CASCADE` 또는 `SET NULL`을 정하고, 위험한 삭제는 "보관(비활성)"으로 대체한다.

## 2. 화면(페이지) 구조
`public/js/pages/<이름>.js` 가 `export default function Page({ route })` 를 내보낸다. 주소는 `public/js/routes.js` 에 이미 등록되어 있다.
- `route.parts` : `#/inventory/items/12` → `['inventory','items','12']`, `route.query` : `?tab=moves` → `{tab:'moves'}`
- 하위 화면 이동은 `navigate('#/...')`, 탭·검색어처럼 같은 화면 안의 상태는 `setQuery({ tab: 'x' })` (새로고침해도 유지됨)
- 불러오기: `import { html, useState, ... , fmtDate, fmtMoney } from '../lib.js'`, `import { api } from '../api.js'`, `import { ... } from '../ui/index.js'`, `import { can, toast, confirmDialog, session } from '../store.js'`

### 공통 부품 (public/js/ui) — 새로 만들지 말고 이것을 쓴다
`PageHeader`, `Card`(title, sub, actions, flush, footer), `Button`(variant: primary/ghost/danger/danger-solid/soft/ai, size:'sm', icon, loading), `IconButton`, `LinkButton`, `Badge`(color: blue/green/amber/red/purple), `Tabs`, `Seg`, `Stat`, `Menu`(… 메뉴), `Callout`(info/warn/danger/success), `Progress`, `Avatar`, `DdayBadge`,
`Field`(label, required, hint, error) + `Input`/`Textarea`/`Select`/`Checkbox`/`FormGrid`/`SearchInput`, `useForm`,
`Modal`(open, title, onClose, footer, size: sm/lg/xl), `confirmDialog({title, message, danger, typeToConfirm})`, `toast.success/error/warn`,
`useApi(url)` → `{data, loading, error, reload, setData}`, `DataTable`(columns, rows, loading, error, empty, onRowClick), `Pagination`,
`EmptyState`, `Loading`, `ErrorState`, `Markdown`, `Icon`(이름 목록: `public/js/ui/icons-data.js`),
AI: `PiiBanner`, `useAI('기능키')`, `AiResult`, `AiButton`, 인쇄: `PrintDoc`, `printNow()`.

### 화면 규칙
- 모든 목록 화면에 **빈 화면(EmptyState + 다음 행동 버튼), 로딩(Loading), 오류(ErrorState + 다시 시도)** 를 둔다.
- 저장·삭제 후 `toast.success('…했습니다.')`. 실패는 `toast.error(e.message)` (서버가 이미 한국어로 보냄).
- 삭제는 `confirmDialog({ danger: true })` 로 한 번 묻는다.
- 권한이 없는 버튼은 숨긴다(`can('manager')`). 서버에서도 반드시 막는다.
- 클릭 수를 줄인다: 자주 하는 일(입고·출고, 체크 등)은 목록에서 바로 할 수 있게.
- 색·크기는 `app.css` 변수와 클래스만 쓴다. 모듈 전용 스타일은 `public/css/mod-<영역>.css` (desk/inventory/docs/hr/facility/assistant)에만 추가한다.
- 인라인 `style=${{...}}`(객체)는 써도 되지만, HTML 문자열 안의 `style="..."` 속성은 보안 정책(CSP) 때문에 쓰지 않는다.
- 표는 `DataTable` 또는 `<div class="table-wrap"><table class="table">`. 태블릿에서 가로 스크롤이 되도록.
- 키보드: 버튼은 `<button>`, 이동은 `<a href>`. 아이콘만 있는 버튼엔 `label`(IconButton).
- 인쇄 화면: `PrintDoc` 안에 내용을 넣고, 버튼 영역에는 `class="no-print"`.

## 3. 대시보드 조각 (`dashboard(user)` 반환값)
```js
{
  todos:    [{ id, module, title, detail?, href, level?: 'info'|'warn'|'danger', icon?, progress?: { done, total } }],
  alerts:   [{ id, module, title, detail?, href, level: 'warn'|'danger', badge? }],      // 재고·유효기간 등 경고
  upcoming: [{ id, module, title, date: 'YYYY-MM-DD', dday: 숫자(남은 일수, 지나면 음수), detail?, href, icon? }], // 30일 이내
  notices:  [...],                                                                       // 공지 모듈만 사용
  today:    { working: [{ name, shift, color }], off: [{ name, reason }] },              // 근무 모듈만 사용
  stats:    [{ key, label, value, unit?, hint?, href?, icon?, color?: 'danger'|'warning' }],
}
```
가볍게 계산할 것(쿼리 몇 개). 권한에 따라 다르게 줄 수 있다(예: 지출 합계는 manager 이상만).

## 4. AI 기능
각 모듈의 `aiFeatures` 배열에 정의한다. 실행·개인정보 필터·예산·비용 기록은 `server/ai/service.js` 가 알아서 한다.
```js
{
  key: 'inventory.parseInvoice',   // '<모듈>.<기능>'
  label: '거래명세서 → 입고 품목 인식', // 관리 화면에 보일 이름
  group: '재고·구매',
  tier: 'fast',                    // fast(짧고 간단) | smart(긴 문서·요약·근거 답변)
  minRole: 'staff',                // 생략하면 staff. 업무 API의 기존 최소 역할을 낮추지 않음
  maxTokens: 1200,
  timeoutSec: 90,                  // (선택) 긴 문서만
  input: v.object({ text: v.string({ min: 2, max: 6000, label: '내용' }) }),
  async build(input, ctx) {        // ctx = { clinic, user, today, baseSystem }
    return { prompt: '...' };      // system을 생략하면 공통 원칙(baseSystem)이 붙음. 직접 줄 땐 ctx.baseSystem + '\n\n' + 추가 지시
  },
  demo(input, ctx) { return '키가 없을 때 보여 줄 그럴듯한 예시 응답 (입력을 반영해서)'; },
  parse(text) { return extractJson(text); }, // (선택) 구조화 결과가 필요할 때. require('../../ai/service').extractJson
}
```
- 화면: `const ai = useAI('inventory.parseInvoice'); await ai.run({ text })` → `ai.result = { text, data, demo, pii, notice, usage }`. 결과는 `<${AiResult} ai=${ai} onApply=${...} />`.
- AI 입력칸 바로 위에는 반드시 `<${PiiBanner} />`.
- AI 실행은 기능 확인 직후 `assertFeatureAccess`로 역할을 검사하고 입력 파싱·문맥 조회·build·demo보다 앞선다. 지출 분류·발주 메시지·온보딩/체크리스트 템플릿 추천은 manager 이상. 설정·키·백업은 기존 admin 경계를 유지한다.
- `demo()`는 키 없이도 기능 흐름을 끝까지 시연할 수 있게, 입력을 반영한 현실적인 예시를 돌려준다. `parse`가 있다면 demo 결과도 parse 가능한 형식이어야 한다(예: JSON 코드블록).
- 프롬프트에 의료광고 규정(효과 보장·과장·비교 금지)과 "모르면 확인 필요" 원칙이 이미 공통으로 들어간다. 기능별 지시만 추가한다.

## 5. 테스트
- `tests/<모듈>.test.js`, Node 내장 `node:test` + `node:assert/strict`. `tests/helpers.js` 의 `startServer({ demo: true })`, `Client`, `makeUser(admin, { name, role, username })` 사용.
- 최소: 목록/추가/수정/삭제, 권한(직원이 실장 전용 API 호출 시 403), 입력 검증(400), 핵심 계산 로직(예: 재고 차감, 연차 잔여, 다음 점검일), 데모 데이터가 들어가는지, AI 기능이 데모 모드로 동작하는지.
- 실행: `node --disable-warning=ExperimentalWarning --test tests/<모듈>.test.js` / 전체: `npm test`
- 각 테스트 파일은 `before`에서 서버를 띄우고 `after`에서 `close()`.

## 6. 데모 데이터
- 한의원 업종은 "가상 하늘한의원"·가상 직원/거래처와 침구실 운영 예시를 사용한다. 치과 업종의 원래 예시는 별도로 유지한다. 실제 환자·회사·사람 정보를 개발·시험에 쓰지 않는다.
- 날짜는 `ctx.today` 기준 상대값(며칠 전/후)으로 만들어 언제 실행해도 자연스럽게.
- 대시보드가 비어 보이지 않도록 경고·예정 항목이 몇 개 생기게 한다.
- demo는 풍부한 허구 업무 이력, starter는 기본 서식만 넣는다. 최초 setup과 명시 초기화를 구분하고 기존 편집 자료를 재시작·업데이트로 다시 채우거나 덮어쓰지 않는다.

## 7. 전송·보관·복구 경계
- 이름·차트번호의 허용 운영 원문과 공급자 전송 사본을 분리한다. `server/ai/pii.js`의 요청별 대응표는 메모리 전용이다. system·문맥·메타데이터를 포함한 최종 요청을 검사하고, 금지/모호 입력은 차단한다. 응답 전체·토큰과 현재 권한·세션·자료 버전을 재검증한 뒤 로컬에서 한 번만 복원하며 모든 종료 경로에서 정리한다. 사람의 확인·수동 적용을 유지한다.
- 모든 이름의 완전 탐지·익명화·법적 적합성을 주장하지 않는다. 실제 자료 보관/파기 기간과 한의원별 설치·위탁 서류는 미확정 운영 조건이며, 백업 보관 개수로 대신하지 않는다.
- API 키 저장·연결 시험·선택·실행을 구분한다. 텍스트 API만 지원하며 구독(SIWC)은 보류다. 가격 없는 사용량은 미산정으로 표시하고 데모·실패·취소를 실제 API 성공으로 합치지 않는다.
- 복구의 단일 엔진은 `server/core/backup.js`의 `restoreFromFile(srcFile, options)`다. 목록/업로드/로컬 도구가 병원·무결성·지원 migration 이력 검사를 공유한다. `migrateOlder: true`와 식별자 없는 백업의 `legacyConfirmation`은 별개다. 다른 병원·미래/알 수 없는 이력은 우회하지 않는다.
- DB만 백업/복원하는 것과 전체 dataDir·config·환경을 옮기는 것은 다르다. 로컬 키·식별자를 임의 재발급하거나 읽을 수 없는 키를 정상으로 감추지 않는다. 실패 시 `restoreRolledBack`과 실제 원본 동작을 확인해야 복귀했다고 말할 수 있다. 실제 절차와 검증 범위는 [GUIDE](GUIDE.md)에 둔다.

## 8. 제3자 원문 보존
[NOTICE](../NOTICE)와 [제3자 목록](../THIRD-PARTY-NOTICES.md)을 배포에 포함한다. 기존 루트 LICENSE, vendor·아이콘·폰트 원문은 별도 권리이며 프로젝트 Unlicense로 덮지 않는다. 의존성/자산이 바뀌면 정확한 설치 버전과 실제 LICENSE/NOTICE·저작권·조건을 대조하고 `docs/licenses/manifest.json`과 원문 사본을 함께 갱신한다. 법적 최종 인증으로 표현하지 않는다.
