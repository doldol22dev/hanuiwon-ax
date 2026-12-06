/*
 * 이 파일이 하는 일: [G. 원내 AI 도우미] 서버 기능
 *
 *  - 원내 매뉴얼·규정 문서를 등록합니다 (붙여넣기 또는 txt/md/csv/docx 파일).
 *    "AI 문서 작성" 메뉴에서 'AI 도우미가 참고'를 켠 문서도 자동으로 함께 검색됩니다.
 *  - 질문하면 search.js 로 관련 문단을 찾고, 그 문단만 근거로 AI가 답합니다(assistant.ask).
 *    답과 함께 근거가 된 문서·문단을 [1], [2] 번호로 보여 줍니다.
 *  - 키가 없는 데모 모드에서도 "관련 문단에서 뽑은 핵심 문장"을 근거와 함께 보여 주므로 쓸 수 있습니다.
 *  - 질문 내용은 저장하지 않습니다 (사용 기록에는 토큰 수와 비용만 남음).
 *
 * API (/api/assistant/...)
 *   GET    /docs           등록 문서 목록 (+ 문서함에서 연결된 문서)
 *   GET    /docs/:id       문서 내용 보기
 *   POST   /docs           등록 { title, category, text } 또는 { title, category, filename, base64 }  (실장 이상)
 *   PATCH  /docs/:id       제목·분류·사용 여부·내용 수정 (실장 이상)
 *   DELETE /docs/:id       삭제 (실장 이상)
 *   GET    /search?q=      AI 없이 관련 문단만 찾기 (비용 없음)
 *   GET    /suggestions    예시 질문
 */
const { all, get, run, tx } = require('../../core/db');
const { v, idParam } = require('../../core/validate');
const { notFound, badRequest } = require('../../core/errors');
const { audit } = require('../../core/audit');
const { requireRole } = require('../../core/auth');
const time = require('../../core/time');
const { extractText } = require('./extract');
const { chunkText, bestSentences } = require('./search');
const { sliceText } = require('../../ai/pii');
const { readSearchCorpus, getIndex, findSources, sourceDescriptor, currentSource, invalidateSearchSources } = require('./sources');
const catalogs = require('../catalogs/store');

const CATEGORIES = ['업무 매뉴얼', '내부 규정', '감염관리', '장비 사용법', '응대 안내', '인사·복무', '기타'];
const MAX_CHARS = 300000; // 문서 하나 최대 글자 수 (약 150쪽)

const migrations = [
  {
    id: 'assistant_001',
    up: `
      CREATE TABLE kb_docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '기타',
        source TEXT NOT NULL DEFAULT 'paste',      -- paste(붙여넣기) / file(파일)
        filename TEXT,
        content TEXT NOT NULL,
        chars INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE kb_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id INTEGER NOT NULL REFERENCES kb_docs(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        heading TEXT,
        text TEXT NOT NULL
      );
      CREATE INDEX idx_kb_chunks_doc ON kb_chunks(doc_id);
    `,
  },
];

/** 문서를 저장하고 조각(chunk)으로 나눠 둠 */
function saveChunks(docId, content) {
  run('DELETE FROM kb_chunks WHERE doc_id = ?', docId);
  chunkText(content).forEach((c, i) => run('INSERT INTO kb_chunks (doc_id, idx, heading, text) VALUES (?, ?, ?, ?)', docId, i, c.heading, c.text));
}

function docView(d, withContent) {
  return {
    id: d.id,
    ref: `kb:${d.id}`,
    title: d.title,
    category: d.category,
    catalog: catalogs.describe('assistant.document', d.category),
    source: d.source,
    filename: d.filename,
    chars: d.chars,
    active: !!d.active,
    chunks: d.chunk_count ?? undefined,
    createdBy: d.created_by_name,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    ...(withContent ? { content: d.content } : {}),
  };
}

const createSchema = v.object({
  title: v.string({ min: 1, max: 120, label: '제목' }),
  category: v.string({ max: 200, optional: true, default: '기타', label: '분류' }),
  text: v.string({ max: MAX_CHARS, optional: true, label: '내용', trim: false }),
  filename: v.string({ max: 200, optional: true }),
  base64: v.string({ max: 28 * 1024 * 1024, optional: true, trim: false }),
});

function register(r) {
  const managerUp = requireRole('manager');

  r.get('/docs', (req, res) => {
    const rows = all(
      `SELECT d.id, d.title, d.category, d.source, d.filename, d.chars, d.active, d.created_at, d.updated_at,
         u.name AS created_by_name, (SELECT COUNT(*) FROM kb_chunks c WHERE c.doc_id = d.id) AS chunk_count
       FROM kb_docs d LEFT JOIN users u ON u.id = d.created_by ORDER BY d.updated_at DESC`
    );
    const linked = readSearchCorpus(req.user).records.filter((d) => d.kind !== 'kb').map((d) => ({
      ref: `${d.kind}:${d.id}`,
      id: d.id,
      title: d.row.title,
      category: d.row.doc_kind || (d.kind === 'post' ? '공지' : '회의록'),
      chars: d.content.length,
      updatedAt: d.row.updated_at,
      href: `#/${{ doc: 'documents', post: 'board', minutes: 'minutes' }[d.kind]}/${d.id}`,
    }));
    res.json({ docs: rows.map((d) => docView(d)), linked, categories: catalogs.list('assistant.document').map((d) => d.id) });
  });

  r.get('/docs/:id', (req, res) => {
    const d = get('SELECT * FROM kb_docs WHERE id = ?', idParam(req.params.id));
    if (!d) throw notFound('문서');
    res.json(docView(d, true));
  });

  r.post('/docs', managerUp, (req, res) => {
    const d = createSchema.parse(req.body);
    d.category = catalogs.resolve('assistant.document', { id: d.category });
    let content = d.text || '';
    let source = 'paste';
    if (d.base64) {
      const buf = Buffer.from(d.base64, 'base64');
      if (buf.length > 20 * 1024 * 1024) throw badRequest('파일이 너무 큽니다. 20MB 이하만 등록할 수 있습니다.');
      content = extractText(d.filename || '', buf);
      source = 'file';
    }
    content = content.replace(/\r\n/g, '\n').trim();
    if (content.length < 10) throw badRequest('문서 내용이 너무 짧거나 글자를 찾지 못했습니다.');
    if (content.length > MAX_CHARS) throw badRequest(`문서가 너무 깁니다. ${MAX_CHARS.toLocaleString('ko-KR')}자 이하로 나눠서 등록해 주세요.`);
    const now = time.nowIso();
    const id = tx(() => {
      const info = run(
        `INSERT INTO kb_docs (title, category, source, filename, content, chars, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        d.title,
        d.category,
        source,
        d.filename,
        content,
        content.length,
        req.user.id,
        now,
        now
      );
      saveChunks(info.lastInsertRowid, content);
      return info.lastInsertRowid;
    });
    audit(req, 'create', 'kb_docs', id, 'AI 도우미 문서 등록');
    res.status(201).json(docView(get('SELECT * FROM kb_docs WHERE id = ?', id)));
  });

  r.patch('/docs/:id', managerUp, (req, res) => {
    const id = idParam(req.params.id);
    const cur = get('SELECT * FROM kb_docs WHERE id = ?', id);
    if (!cur) throw notFound('문서');
    const d = v
      .object({
        title: v.string({ min: 1, max: 120, label: '제목' }),
        category: v.string({ max: 200, label: '분류' }),
        active: v.bool(),
        text: v.string({ min: 10, max: MAX_CHARS, label: '내용', trim: false }),
      })
      .partial()
      .parse(req.body);
    if ('category' in d) d.category = catalogs.resolve('assistant.document', { id: d.category }, { currentId: cur.category });
    const content = d.text !== undefined ? d.text.replace(/\r\n/g, '\n').trim() : cur.content;
    tx(() => {
      run(
        'UPDATE kb_docs SET title = ?, category = ?, active = ?, content = ?, chars = ?, updated_at = ? WHERE id = ?',
        d.title ?? cur.title,
        d.category ?? cur.category,
        'active' in d ? d.active : cur.active,
        content,
        content.length,
        time.nowIso(),
        id
      );
      if (d.text !== undefined) saveChunks(id, content);
    });
    audit(req, 'update', 'kb_docs', id, 'AI 도우미 문서 수정');
    res.json(docView(get('SELECT * FROM kb_docs WHERE id = ?', id)));
  });

  r.delete('/docs/:id', managerUp, (req, res) => {
    const id = idParam(req.params.id);
    const cur = get('SELECT * FROM kb_docs WHERE id = ?', id);
    if (!cur) throw notFound('문서');
    run('DELETE FROM kb_docs WHERE id = ?', id);
    audit(req, 'delete', 'kb_docs', id, 'AI 도우미 문서 삭제');
    res.json({ ok: true });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q || '').slice(0, 300);
    res.json({ q, results: q.trim() ? findSources(q, req.user, 8).map(({ text, ...source }) => source) : [] });
  });

  r.get('/source', (req, res) => res.json(currentSource(req.query, req.user)));

  r.get('/suggestions', (req, res) => {
    const idx = getIndex(req.user);
    const headings = [...new Set(idx.docs.map((d) => d.chunk.heading).filter((h) => h && h.length >= 3 && h.length <= 24))];
    const picks = headings.slice(0, 40).sort(() => Math.random() - 0.5).slice(0, 4);
    const clean = (h) => h.replace(/^제\s?\d+\s?조\s*/, '').replace(/^\d+[.)]\s*/, '').replace(/[()]/g, '').trim();
    res.json({ suggestions: picks.map((h) => `${clean(h)} 관련 내용을 알려 주세요`), docCount: new Set(idx.docs.map((d) => d.chunk.docRef)).size });
  });
}

// ---------- AI 기능 ----------
const askInput = v.object({
  question: v.string({ min: 2, max: 1000, label: '질문' }),
});

const aiFeatures = [
  {
    key: 'assistant.ask',
    label: '원내 AI 도우미 질문',
    group: '원내 AI 도우미',
    tier: 'smart',
    maxTokens: 1200,
    input: askInput,
    build(input, ctx) {
      const corpus = readSearchCorpus(ctx.user);
      const sources = findSources(input.question, ctx.user, 5, corpus);
      const context = sources.length
        ? sources.map((s) => `[${s.n}] 문서: ${s.title}${s.heading ? ' > ' + s.heading : ''}\n${s.text}`).join('\n\n---\n\n')
        : '(관련 문서를 찾지 못했습니다)';
      const system = [
        ctx.baseSystem,
        '',
        '추가 지시: 당신은 원내 규정·매뉴얼 도우미입니다.',
        '- 아래 [원내 문서]에 있는 내용만 근거로 답합니다. 문서에 없는 내용은 추측하지 말고 "등록된 원내 문서에서 찾지 못했습니다. 원장님/실장님께 확인해 주세요."라고 답합니다.',
        '- 근거로 쓴 문단 번호를 문장 끝에 [1], [2]처럼 붙입니다.',
        '- 답은 짧고 실무적으로: 핵심 한두 문장 → 필요하면 단계별 목록.',
      ].join('\n');
      const messages = [{ role: 'user', content: `[원내 문서]\n${context}\n\n[질문]\n${input.question}` }];
      const { records, ...binding } = corpus;
      return {
        system, messages,
        sourceVersion: { ...binding, descriptors: sources.map(sourceDescriptor) },
        evidence: sources.map(({ n, title, heading, text }) => ({ n, title, heading, text })),
        sources: sources.map(({ n, title, heading, snippet, score }) => ({ n, title, heading, snippet, score })),
      };
    },
    demo(input, ctx) {
      const sources = ctx.built.evidence;
      if (!sources.length) {
        return '등록된 원내 문서에서 관련 내용을 찾지 못했습니다. 원장님/실장님께 확인해 주세요.\n\n(데모 모드: 관련 문단을 찾아 보여 주는 기능만 동작합니다. AI 키를 넣으면 문서 내용을 바탕으로 자연스럽게 답합니다.)';
      }
      const lines = ['등록된 원내 문서에서 찾은 관련 내용입니다.', ''];
      for (const s of sources.slice(0, 3)) {
        const sents = bestSentences(s.text, input.question, 2);
        lines.push(`- ${(sents.length ? sents.join(' ') : sliceText(s.text, 160)).replace(/\s+/g, ' ')} [${s.n}]`);
      }
      lines.push('', '(데모 모드: 관련 문장을 그대로 보여 드렸습니다. AI 키를 넣으면 이 근거를 바탕으로 정리된 답을 드립니다.)');
      return lines.join('\n');
    },
  },
];

// ---------- 데모 데이터 ----------
const DEMO_DOCS = [
  {
    title: '원내 복무 규정',
    category: '인사·복무',
    content: `# 원내 복무 규정

## 제1조 근무 시간
평일 근무는 09:00부터 18:30까지이며, 진료 시작 30분 전까지 출근해 오픈 체크를 합니다.
토요일은 09:00부터 14:00까지 교대로 근무합니다. 근무표는 매월 25일까지 다음 달 근무표를 확정해 공지합니다.

## 제2조 지각·조퇴
지각이 예상되면 출근 시간 전까지 실장에게 전화 또는 메시지로 알립니다.
조퇴는 하루 전까지 연차·휴가 메뉴에서 반차로 신청합니다. 급한 경우 실장 승인 후 사후 신청할 수 있습니다.

## 제3조 연차 사용
연차는 사용 희망일 7일 전까지 연차·휴가 메뉴에서 신청합니다. 같은 날 휴가자가 2명 이상이면 진료 일정을 위해 조정을 요청할 수 있습니다.
반차는 오전(09:00~13:00) 또는 오후(14:00~18:30) 단위로 사용합니다.
연말에 남은 연차는 다음 해 1월 중 사용 계획을 협의합니다.

## 제4조 복장과 위생
근무 중에는 지급된 근무복과 실내화를 착용합니다. 진료실에서는 장신구(반지, 팔찌)를 착용하지 않습니다.
손톱은 짧게 유지하고 진료 전후 손 위생을 지킵니다.

## 제5조 개인정보 보호
환자 정보는 업무 목적 외에 열람·복사·외부 전송하지 않습니다.
개인 휴대전화로 환자 정보를 촬영하거나 메신저로 보내지 않습니다.
AI 도구(이 서비스 포함)에는 환자 이름, 연락처, 주민등록번호, 차트번호, 진료 내용을 입력하지 않습니다.
`,
  },
  {
    title: '응급 상황 대응 절차',
    category: '업무 매뉴얼',
    content: `# 응급 상황 대응 절차

## 1. 진료 중 환자가 어지러움을 호소할 때
즉시 진료를 멈추고 체어를 눕혀 다리를 약간 올립니다. 원장에게 바로 알리고 활력징후 측정을 준비합니다.
산소와 응급키트를 체어 옆으로 가져옵니다.

## 2. 응급키트 위치와 점검
응급키트와 산소통은 2진료실 입구 왼쪽 수납장에 있습니다.
매월 첫째 주 월요일에 응급약품 유효기간과 산소 잔량을 점검하고 체크리스트에 기록합니다.
자동심장충격기(AED)는 데스크 뒤 벽에 있으며 배터리 표시등을 주 1회 확인합니다.

## 3. 119 신고
원장이 지시하면 데스크 담당자가 119에 신고합니다. 병원 주소와 층수, 엘리베이터 위치를 정확히 안내합니다.
구급대가 도착하면 직원 한 명이 1층 입구에서 안내합니다.

## 4. 기록
상황이 끝나면 당일 안에 원장과 실장이 발생 경위를 공지·인수인계 보드에 내부 보고로 남깁니다. 환자 개인정보는 보드에 적지 않습니다.
`,
  },
];

// 아래 내용은 기능을 둘러보기 위한 가상 운영 예시이며 진료·법률 지침이 아닙니다.
const HANUIWON_DEMO_DOCS = [
  ['치료실 오픈·마감 안내', '업무 매뉴얼', [
    ['오픈 점검', '오픈 담당자는 침상 시트와 물품함 표시를 확인하고 멸균침·알코올 솜·장갑의 부족 수량을 점검표에 적습니다. 포장이 손상된 물품은 사용하지 않고 담당자에게 전달합니다.'],
    ['마감 인수인계', '마감 담당자는 점검표의 미완료 항목과 온열장비 전원을 확인합니다. 수리 요청과 부족 소모품은 공지·인수인계 보드에 남겨 다음 근무자가 이어받게 합니다.'],
    ['점검 기록 찾기', '장비·시설 메뉴에서 점검 이력을 열고 같은 날짜의 인수인계 글을 대조합니다. 처리 완료와 사용 가능 여부는 담당자 확인 후 각각 기록합니다.'],
  ]],
  ['소모품 보관·구매 요청 안내', '업무 매뉴얼', [
    ['보관 위치 확인', '소모품함은 멸균침·거즈·장갑 등 품목과 규격별로 구분합니다. 담당자는 재고 목록의 보관 위치와 실물 수량을 대조하고 유효기간이 가까운 물품을 확인합니다.'],
    ['부족 품목 요청', '구매가 필요한 품목은 구매목록에 기록합니다. 구매 여부 체크는 실제 재고 입고가 아니므로, 물품을 받은 담당자가 별도로 입고 내용을 확인합니다.'],
    ['확인되지 않은 정보', '재고 목록만으로 물품의 진료 용도나 사용 가능 여부를 판단하지 않습니다. 규격이 다르거나 포장이 손상된 물품은 실장에게 확인하고 임의 대체하지 않습니다.'],
  ]],
  ['온열장비 점검·수리 요청 안내', '장비 사용법', [
    ['점검 이력 작성', '온열장비에서 이상한 냄새·소음·전선 손상이 발견되면 사용을 중단하고 담당자에게 알립니다. 장비 이름과 발견 시각·증상을 장비 이력에 적고 환자 정보는 적지 않습니다.'],
    ['점검 일정', '이번 달 시설 점검과 다음 달 예정 항목을 구분합니다. 점검 완료와 장비의 사용 가능 여부는 별도 항목으로 기록하고 업체 점검 결과를 확인합니다.'],
  ]],
  ['데스크 안내문 확인 절차', '응대 안내', [
    ['진료시간 안내 확인', '데스크 담당자는 저장된 병원 진료시간과 최신 휴진 공지를 확인한 뒤 예약 변경을 안내합니다. 주차 위치와 접수 마감시간도 최신 안내를 기준으로 답합니다.'],
    ['미확인 질문 전달', '자동차보험·실손·첩약 시범사업의 적용 여부와 금액은 담당자 확인 후 안내합니다. 등록된 자료에 답이 없으면 추측하지 않고 실장에게 질문을 전달합니다.'],
  ]],
  ['회의 후속 업무 확인 안내', '내부 규정', [
    ['기한 뜻 확인', '회의록에서 오늘·이번 주·이번 달·미정·가능한 빨리·직접 날짜를 구분합니다. 설정이 없는 상대 기한은 임의 날짜로 확정하지 않습니다.'],
    ['공동 할 일 확인', '담당자는 회의록의 담당자와 기한을 확인하고 처리 결과를 공동 체크합니다. 담당자 표시는 자료 읽기 권한과 별개입니다.'],
  ]],
  ['신규 직원 첫 주 업무 안내', '인사·복무', [
    ['첫날 확인', '신규 직원은 출근 후 공지·근무표를 확인하고 온보딩 목록에서 담당 선생님과 교육 항목을 확인합니다. 설명을 듣고 실제 위치를 확인한 항목만 완료 체크합니다.'],
    ['첫 주 확인', '담당 선생님과 소모품 보관 위치·마감 점검·수리 연락 방법을 확인합니다. 인사 서류와 개인 연락처는 공용 서식함이나 AI 검색 문서에 올리지 않습니다.'],
  ]],
  ['자료 공유·검색 안내', '기타', [
    ['공동과 비공개', '직원 공동 자료와 작성자·관리자만 읽는 자료를 구분합니다. 검색 참여를 켜도 원래 읽기 권한을 넓히지 않습니다.'],
    ['출처 확인', 'AI 답변의 근거 카드를 누르면 현재 권한과 원문을 확인합니다. 원문 수정이나 검색 참여 해제 뒤에는 다시 질문해야 합니다.'],
  ]],
  ['보관된 지난달 운영 안내', '업무 매뉴얼', [
    ['지난달 자료 보관', '이 문서는 검색에서 제외한 지난달 운영 예시입니다. 참고 문서 관리에서 직접 열어 지난달 안내를 확인할 수 있지만 현재 업무는 최신 공지를 따릅니다.'],
  ]],
].map(([title, category, sections], index) => ({
  title, category, active: index !== 7,
  content: '# ' + title + '\n\n시연용 예시입니다. 실제 원내 절차에 맞게 확인하고 수정해 주세요.\n\n' + sections.map(([heading, text]) => `## ${heading}\n${text}`).join('\n\n'),
}));

function seed(ctx) {
  const now = time.nowIso();
  const hanuiwon = ctx.profile?.industry === 'hanuiwon';
  for (const [index, d] of (hanuiwon ? HANUIWON_DEMO_DOCS : DEMO_DOCS).entries()) {
    if (!catalogs.describe('assistant.document', d.category).active) continue;
    const created = hanuiwon ? `${time.addDays(ctx.today, -index * 3)}T01:00:00.000Z` : now;
    const info = run(
      `INSERT INTO kb_docs (title, category, source, content, chars, created_by, created_at, updated_at, active) VALUES (?, ?, 'paste', ?, ?, ?, ?, ?, ?)`,
      d.title,
      d.category,
      d.content.trim(),
      d.content.trim().length,
      ctx.users.admin,
      created,
      created,
      d.active === false ? 0 : 1
    );
    saveChunks(info.lastInsertRowid, d.content.trim());
  }
}

module.exports = {
  name: 'assistant',
  migrations,
  register,
  aiFeatures,
  seed,
  resetTables: ['kb_chunks', 'kb_docs'],
  findSources,
  readSearchCorpus,
  getIndex,
  invalidateSearchSources,
  CATEGORIES,
};
