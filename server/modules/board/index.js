/*
 * 이 파일이 하는 일: [A. 데스크] 공지·인수인계 보드의 서버 기능입니다. (다른 모듈을 만들 때 본보기로 삼는 모듈)
 *
 *   - 공지(notice): 실장·원장이 작성. 위에 고정(pinned) 가능. 중요도(일반/중요/긴급).
 *   - 인수인계(handover): 누구나 작성. 다음 근무자에게 넘길 일.
 *   - 읽음 확인: 글을 열면 읽음으로 기록되고, 누가 아직 안 읽었는지 볼 수 있습니다.
 *   - AI: 대충 적은 메모를 깔끔한 공지/인수인계 글로 다듬어 줍니다. (board.polish)
 *
 * API (/api/board/...)
 *   GET    /posts            목록 (kind, q, page, archived)
 *   GET    /posts/:id        상세 + 읽은 사람/안 읽은 사람
 *   POST   /posts            작성
 *   PATCH  /posts/:id        수정 (작성자 또는 실장 이상)
 *   DELETE /posts/:id        삭제 (작성자 또는 실장 이상)
 *   POST   /posts/:id/read   읽음 표시
 */
const { all, get, run, tx, where } = require('../../core/db');
const { v, idParam } = require('../../core/validate');
const { notFound, forbidden, badRequest } = require('../../core/errors');
const { audit } = require('../../core/audit');
const { hasRole, assertFeatureAccess } = require('../../core/auth');
const time = require('../../core/time');
const { sliceText } = require('../../ai/pii');

const KIND_LABEL = { notice: '공지', handover: '인수인계' };
const IMPORTANCE = ['normal', 'important', 'urgent'];

const migrations = [
  {
    id: 'board_001',
    up: `
      CREATE TABLE posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('notice','handover')),
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        importance TEXT NOT NULL DEFAULT 'normal' CHECK (importance IN ('normal','important','urgent')),
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        due_date TEXT,                           -- (인수인계) 언제까지 확인/처리할 일인지
        author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_posts_kind ON posts(kind, archived, created_at);
      CREATE TABLE post_reads (
        post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        read_at TEXT NOT NULL,
        PRIMARY KEY (post_id, user_id)
      );
    `,
  },
  {
    id: 'board_002',
    up: `
      ALTER TABLE posts ADD COLUMN visibility TEXT NOT NULL DEFAULT 'shared' CHECK(visibility IN ('shared','private'));
      ALTER TABLE posts ADD COLUMN include_in_kb INTEGER NOT NULL DEFAULT 0 CHECK(include_in_kb IN (0,1));
    `,
  },
];

const postSchema = v.object({
  kind: v.enum(['notice', 'handover'], { label: '종류' }),
  title: v.string({ min: 1, max: 120, label: '제목' }),
  body: v.string({ max: 10000, optional: true, default: '', trim: false, label: '내용' }),
  importance: v.enum(IMPORTANCE, { optional: true, default: 'normal', label: '중요도' }),
  pinned: v.bool(),
  dueDate: v.date({ optional: true, label: '확인 기한' }),
  visibility: v.enum(['shared', 'private'], { optional: true, default: 'shared', label: '읽기 범위' }),
  includeInKb: v.bool(),
});

/** 제목과 건수를 읽기 전부터 같은 공개 범위를 적용합니다. */
function postVisibility(user) {
  assertFeatureAccess({ minRole: 'staff' }, user);
  return { sql: "(p.visibility = 'shared' OR p.author_id = :me OR :manager = 1)", params: { me: user.id, manager: hasRole(user, 'manager') ? 1 : 0 } };
}

function readPostSources(user) {
  const access = postVisibility(user);
  return all(`SELECT p.* FROM posts p WHERE p.kind = 'notice' AND p.archived = 0 AND p.include_in_kb = 1 AND ${access.sql} ORDER BY p.id`, access.params);
}

function readablePost(id, user, detail = false) {
  const access = postVisibility(user);
  const p = get(`${detail ? LIST_SQL : 'SELECT p.* FROM posts p'} WHERE p.id = :id AND ${access.sql}`, { ...access.params, id });
  if (!p) throw notFound('글');
  return p;
}

/** 목록·상세에서 공통으로 쓰는 모양으로 바꾸기 */
function toView(p, userId) {
  return {
    id: p.id,
    kind: p.kind,
    kindLabel: KIND_LABEL[p.kind],
    title: p.title,
    body: p.body,
    importance: p.importance,
    pinned: !!p.pinned,
    archived: !!p.archived,
    visibility: p.visibility,
    includeInKb: !!p.include_in_kb,
    dueDate: p.due_date,
    authorId: p.author_id,
    authorName: p.author_name || '(삭제된 사용자)',
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    readCount: p.read_count ?? 0,
    readerTotal: p.reader_total,
    readByMe: !!p.read_by_me,
    mine: p.author_id === userId,
  };
}

const LIST_SQL = `
  SELECT p.*, u.name AS author_name,
    (SELECT COUNT(*) FROM post_reads r JOIN users reader ON reader.id = r.user_id WHERE r.post_id = p.id
      AND (p.visibility = 'shared' OR (reader.status = 'active' AND (reader.id = p.author_id OR reader.role IN ('manager','admin'))))) AS read_count,
    (SELECT COUNT(*) FROM users reader WHERE reader.status = 'active'
      AND (p.visibility = 'shared' OR reader.id = p.author_id OR reader.role IN ('manager','admin'))) AS reader_total,
    EXISTS (SELECT 1 FROM post_reads r WHERE r.post_id = p.id AND r.user_id = :me) AS read_by_me
  FROM posts p LEFT JOIN users u ON u.id = p.author_id`;

/** 작성자 본인이거나 실장 이상만 수정·삭제 가능 */
function canEdit(user, post) {
  return post.author_id === user.id || hasRole(user, 'manager');
}

function register(r) {
  r.get('/posts', (req, res) => {
    const q = req.query;
    const kind = q.kind === 'notice' || q.kind === 'handover' ? q.kind : null;
    const page = Math.max(1, Number(q.page) || 1);
    const size = 30;
    const access = postVisibility(req.user);
    const w = where([
      [access.sql],
      [kind && 'p.kind = :kind'],
      [q.archived === '1' ? 'p.archived = 1' : 'p.archived = 0'],
      [q.q && '(p.title LIKE :q OR p.body LIKE :q)'],
      [q.unread === '1' && 'NOT EXISTS (SELECT 1 FROM post_reads r WHERE r.post_id = p.id AND r.user_id = :me)'],
    ]);
    const params = { ...access.params, kind, q: q.q ? `%${q.q}%` : null, limit: size, offset: (page - 1) * size };
    const total = get(`SELECT COUNT(*) AS n FROM posts p ${w.sql}`, params).n;
    const rows = all(`${LIST_SQL} ${w.sql} ORDER BY p.pinned DESC, p.created_at DESC LIMIT :limit OFFSET :offset`, params);
    const activeUsers = get("SELECT COUNT(*) AS n FROM users WHERE status = 'active'").n;
    res.json({ rows: rows.map((p) => toView(p, req.user.id)), total, page, size, activeUsers });
  });

  r.get('/posts/:id', (req, res) => {
    const id = idParam(req.params.id);
    const p = readablePost(id, req.user, true);
    const readers = all(
      `SELECT u.id, u.name, u.job_title AS jobTitle, r.read_at AS readAt FROM post_reads r JOIN users u ON u.id = r.user_id
       WHERE r.post_id = :id AND (:visibility = 'shared' OR (u.status = 'active' AND (u.id = :author OR u.role IN ('manager','admin')))) ORDER BY r.read_at`,
      { id, visibility: p.visibility, author: p.author_id }
    );
    const unread = all(
      `SELECT id, name, job_title AS jobTitle FROM users WHERE status = 'active'
       AND (:visibility = 'shared' OR id = :author OR role IN ('manager','admin'))
       AND id NOT IN (SELECT user_id FROM post_reads WHERE post_id = :id) ORDER BY id`,
      { id, visibility: p.visibility, author: p.author_id }
    );
    res.json({ ...toView(p, req.user.id), readers, unread, canEdit: canEdit(req.user, p) });
  });

  r.post('/posts', (req, res) => {
    const d = postSchema.parse(req.body);
    // 공지와 상단 고정은 실장 이상만
    if (d.kind === 'notice' && !hasRole(req.user, 'manager')) throw forbidden();
    if (d.pinned && !hasRole(req.user, 'manager')) d.pinned = false;
    if (d.kind === 'handover' && ('visibility' in req.body || 'includeInKb' in req.body)) throw badRequest('인수인계에는 공개 범위나 검색 참여를 설정하지 않습니다.');
    if (!hasRole(req.user, 'manager')) d.includeInKb = false;
    const now = time.nowIso();
    const id = tx(() => {
      const info = run(
        `INSERT INTO posts (kind, title, body, importance, pinned, due_date, author_id, created_at, updated_at, visibility, include_in_kb)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        d.kind,
        d.title,
        d.body,
        d.importance,
        d.pinned,
        d.dueDate,
        req.user.id,
        now,
        now,
        d.visibility,
        d.includeInKb
      );
      // 작성자는 자동으로 읽음 처리
      run('INSERT INTO post_reads (post_id, user_id, read_at) VALUES (?, ?, ?)', info.lastInsertRowid, req.user.id, now);
      return info.lastInsertRowid;
    });
    audit(req, 'create', 'posts', id, `${KIND_LABEL[d.kind]} 작성`);
    res.status(201).json(toView(get(`${LIST_SQL} WHERE p.id = :id`, { id, me: req.user.id }), req.user.id));
  });

  r.patch('/posts/:id', (req, res) => {
    const id = idParam(req.params.id);
    const p = readablePost(id, req.user);
    if (!canEdit(req.user, p)) throw forbidden();
    const d = postSchema.partial().parse(req.body);
    if ((d.kind ?? p.kind) === 'handover') {
      if ('visibility' in d || 'includeInKb' in d || p.visibility !== 'shared') throw badRequest('비공개 공지를 자동 공개하거나 인수인계에 검색 설정을 넣을 수 없습니다.');
      d.includeInKb = false;
    }
    if ('includeInKb' in d && !hasRole(req.user, 'manager') && (d.kind ?? p.kind) === 'notice') {
      if (Object.keys(d).length === 1 && req.body.archived === undefined) throw forbidden();
      delete d.includeInKb;
    }
    if ('pinned' in d && !hasRole(req.user, 'manager')) delete d.pinned;
    if (d.kind === 'notice' && p.kind !== 'notice' && !hasRole(req.user, 'manager')) throw forbidden();
    const archived = req.body.archived === undefined ? p.archived : v.bool()(req.body.archived);
    run(
      `UPDATE posts SET kind = ?, title = ?, body = ?, importance = ?, pinned = ?, due_date = ?, archived = ?, visibility = ?, include_in_kb = ?, updated_at = ? WHERE id = ?`,
      d.kind ?? p.kind,
      d.title ?? p.title,
      d.body ?? p.body,
      d.importance ?? p.importance,
      'pinned' in d ? d.pinned : p.pinned,
      'dueDate' in d ? d.dueDate : p.due_date,
      archived,
      d.visibility ?? p.visibility,
      'includeInKb' in d ? d.includeInKb : p.include_in_kb,
      time.nowIso(),
      id
    );
    audit(req, 'update', 'posts', id, `글 수정${archived !== p.archived ? (archived ? ' (보관)' : ' (보관 해제)') : ''}`);
    res.json(toView(get(`${LIST_SQL} WHERE p.id = :id`, { id, me: req.user.id }), req.user.id));
  });

  r.delete('/posts/:id', (req, res) => {
    const id = idParam(req.params.id);
    const p = readablePost(id, req.user);
    if (!canEdit(req.user, p)) throw forbidden();
    run('DELETE FROM posts WHERE id = ?', id);
    audit(req, 'delete', 'posts', id, '글 삭제');
    res.json({ ok: true });
  });

  r.post('/posts/:id/read', (req, res) => {
    const id = idParam(req.params.id);
    readablePost(id, req.user);
    run('INSERT OR IGNORE INTO post_reads (post_id, user_id, read_at) VALUES (?, ?, ?)', id, req.user.id, time.nowIso());
    res.json({ ok: true });
  });
}

// ---------- AI 기능 ----------
const aiFeatures = [
  {
    key: 'board.polish',
    label: '공지·인수인계 글 다듬기',
    group: '데스크',
    tier: 'fast',
    maxTokens: 900,
    input: v.object({
      kind: v.enum(['notice', 'handover'], { label: '종류' }),
      text: v.string({ min: 2, max: 3000, label: '메모' }),
      sourceId: v.id({ optional: true }),
    }),
    build(input, ctx) {
      let sourceVersion;
      if (input.sourceId) {
        const row = readablePost(input.sourceId, ctx.user);
        if (!canEdit(ctx.user, row)) throw forbidden();
        sourceVersion = { id: row.id, version: require('node:crypto').createHash('sha256').update(JSON.stringify(row)).digest('hex') };
      }
      const what = input.kind === 'notice' ? '직원 대상 원내 공지' : '다음 근무자에게 넘기는 인수인계';
      return {
        sourceVersion,
        prompt: [
          `아래 메모를 ${what} 글로 다듬어 주세요.`,
          '형식:',
          '첫 줄: "제목: (20자 이내 제목)"',
          '빈 줄 다음에 본문. 본문은 핵심을 먼저, 할 일은 "- " 목록으로, 날짜·시간·담당자는 메모에 있는 그대로 유지.',
          '메모에 없는 사실은 추가하지 마세요.',
          '',
          '[메모]',
          input.text,
        ].join('\n'),
      };
    },
    demo(input) {
      const lines = input.text
        .split(/\n|(?<=[.!?。])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const first = lines[0] || input.text;
      const title = (input.kind === 'notice' ? '[공지] ' : '[인수인계] ') + sliceText(first.replace(/[.!?]$/, ''), 18);
      return [
        `제목: ${title}`,
        '',
        input.kind === 'notice' ? '안녕하세요, 원내 공지 드립니다.' : '다음 근무자분께 전달드립니다.',
        '',
        ...lines.map((l) => `- ${l.replace(/[.]$/, '')}`),
        '',
        input.kind === 'notice' ? '확인 후 읽음 표시 부탁드립니다.' : '처리 후 보드에 완료 표시 부탁드립니다.',
        '',
        '(데모 모드 예시입니다. AI 키를 넣으면 실제 AI가 문장을 다듬습니다.)',
      ].join('\n');
    },
    parse(text) {
      const m = text.match(/^\s*제목\s*[:：]\s*(.+)\s*\n([\s\S]*)$/);
      if (!m) return { title: '', body: text.trim() };
      return { title: m[1].trim().slice(0, 120), body: m[2].trim() };
    },
  },
];

// ---------- 대시보드 ----------
function dashboard(user) {
  const access = postVisibility(user);
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const rows = all(
    `${LIST_SQL} WHERE ${access.sql} AND p.archived = 0 AND (p.pinned = 1 OR p.created_at >= :since) ORDER BY p.pinned DESC, p.created_at DESC LIMIT 6`,
    { ...access.params, since }
  );
  const unreadImportant = get(
    `SELECT COUNT(*) AS n FROM posts p WHERE p.archived = 0 AND p.importance != 'normal'
     AND ${access.sql} AND NOT EXISTS (SELECT 1 FROM post_reads r WHERE r.post_id = p.id AND r.user_id = :me)`,
    access.params
  ).n;
  const handoversDue = all(
    `SELECT p.id, p.title, p.due_date FROM posts p WHERE ${access.sql} AND p.kind = 'handover' AND p.archived = 0 AND p.due_date IS NOT NULL AND p.due_date <= :today ORDER BY p.due_date LIMIT 5`,
    { ...access.params, today: time.today() }
  );
  const todos = [];
  if (unreadImportant > 0) {
    todos.push({ id: 'board-unread', module: 'board', title: `안 읽은 중요 공지 ${unreadImportant}건`, href: '#/board?unread=1', level: 'warn' });
  }
  for (const h of handoversDue) {
    todos.push({ id: `handover-${h.id}`, module: 'board', title: `인수인계: ${h.title}`, detail: h.due_date < time.today() ? '기한 지남' : '오늘까지', href: `#/board/${h.id}`, level: h.due_date < time.today() ? 'danger' : 'warn' });
  }
  return {
    notices: rows.map((p) => ({
      id: p.id,
      kind: p.kind,
      kindLabel: KIND_LABEL[p.kind],
      title: p.title,
      pinned: !!p.pinned,
      importance: p.importance,
      author: p.author_name,
      createdAt: p.created_at,
      unread: !p.read_by_me,
      href: `#/board/${p.id}`,
    })),
    todos,
  };
}

// ---------- 데모 데이터 ----------
function seed(ctx) {
  const { users, today } = ctx;
  const at = (daysAgo, h = 9) => {
    const d = time.parseDate(time.addDays(today, -daysAgo));
    d.setHours(h, 10);
    return d.toISOString();
  };
  const hanuiwon = ctx.profile?.industry === 'hanuiwon';
  const posts = hanuiwon ? [
    ['notice', '이번 주 치료실·데스크 업무 안내', '오픈·마감 점검은 당일 근무자가 나눠 진행해 주세요.\n\n- 치료실: 장갑·거즈 잔량과 정리 상태 확인\n- 데스크: 진료시간·주차 안내문 최신본 사용\n- 미완료 항목은 인수인계에 담당자와 기한을 적기\n\n추가 물품 요청은 김수진 실장에게 전달해 주세요.', 'important', 1, users.admin, 0, 'shared', 1],
    ['notice', '소모품 정리 후 보관 위치 안내', '장갑과 거즈는 침구실 물품함, 종이컵과 복사용지는 공용 비품함에 정리했습니다.\n\n먼저 들어온 물품이 앞에 오도록 놓아 주세요. 박서연 선생님이 구매목록을 취합합니다. 구매 체크만으로 재고가 늘지 않으니, 물품을 받으면 수량을 대조한 뒤 입고 기록도 남겨 주세요.', 'normal', 0, users.manager, 2, 'shared', 1],
    ['notice', '다음 달 근무표·휴가 일정 확인 요청', `다음 달 근무표 초안을 등록했습니다. 목요일 야간과 토요일 오전 교대 순번을 확인해 주세요.\n\n변경 희망일과 휴가 신청은 ${time.addDays(today, 3)}까지 김수진 실장에게 알려 주세요. 겹치는 일정은 승인 전에 함께 조정하겠습니다.`, 'normal', 0, users.manager, 6],
    ['notice', '거래처 납기·장비 점검 견적 확인 메모', '실장 확인 사항입니다.\n\n- 한빛물품: 보관 라벨 미도착 건 배송일 회신 받기\n- 대한장비: 침구실 온열기 2번 점검 가능일과 출장비 확인\n- 확인된 비용과 일정은 원장 검토 후 발주·방문 확정\n\n아직 회신받지 않은 항목은 확정 일정으로 안내하지 않습니다.', 'important', 0, users.manager, 3, 'private', 1],
    ['notice', '주차·오시는 길 안내문 정리 완료', '데스크 안내문을 병원 설정에 등록된 주차·위치 안내와 맞췄습니다.\n\n오지민 선생님은 전화 응대와 안내 문자 작성 시 최신본을 사용해 주세요. 주차 지원 시간과 비용 문의는 데스크에서 확인 후 안내하고, 이전 출력물은 수거해 주세요.', 'normal', 0, users.admin, 10, 'shared', 1],
    ['notice', '지난달 소모품함 정리 결과', '공용 비품함의 종이컵·복사용지 위치 정리를 마쳤습니다. 당시 사용한 임시 이름표는 새 이름표로 교체했습니다.\n\n보관용 기록입니다. 현재 위치는 최근 소모품 보관 위치 공지를 확인해 주세요.', 'normal', 0, users.manager, 32, 'shared', 0, 1],
    ['handover', '침구실 물품함 이름표 교체 부탁드립니다', '박서연 선생님께 전달합니다.\n- 장갑·거즈 서랍 이름표가 흐려져 새로 출력해야 합니다.\n- 새 이름표 파일은 데스크 공용 폴더에 있습니다.\n- 오늘 마감 전에 부착한 뒤 이 글에 처리 결과를 남겨 주세요.', 'important', 0, users.hyg1, 0, 'shared', 0, 0, today],
    ['handover', '대기실 주차 안내판 부착 상태 확인', `주차 안내문 출력과 기존 안내판 수거를 마쳤습니다.\n\n오지민 선생님은 ${time.addDays(today, 2)}까지 새 안내판 모서리 들뜸과 글자 가독성을 확인해 주세요. 재출력이 필요하면 김수진 실장에게 알려 주세요.`, 'normal', 0, users.nurse, 1, 'shared', 0, 0, time.addDays(today, 2)],
    ['handover', '침구실 온열기 2번 점검 회신 대기', `온열기 2번 표시창이 간헐적으로 꺼져 사용을 보류하고 점검 요청서를 남겼습니다.\n\n김수진 실장님, 대한장비에 방문 가능일 확인 부탁드립니다. ${time.addDays(today, -1)}까지 받기로 한 회신이 아직 없습니다. 이준서 선생님 확인 전에는 사용을 재개하지 말아 주세요.`, 'urgent', 0, users.nurse || users.hyg1, 4, 'shared', 0, 0, time.addDays(today, -1)],
    ['handover', '공용 비품함 정리 인수인계 완료', `종이컵과 복사용지를 비품함에 옮기고 선반 이름표를 붙였습니다.\n\n${time.addDays(today, -10)} 김수진 실장 확인을 마쳐 보관합니다. 이후 위치 변경은 최신 공지를 확인해 주세요.`, 'normal', 0, users.desk || users.hyg2, 15, 'shared', 0, 1, time.addDays(today, -10)],
  ] : [
    ['notice', '11월 진료시간 변경 안내 (매주 목요일 야간진료)', '11월부터 매주 목요일은 20:00까지 야간진료를 합니다.\n\n- 야간 근무는 근무표에서 확인해 주세요.\n- 전화 응대 시 변경된 진료시간으로 안내 부탁드립니다.\n- 홈페이지·안내 문자 문구는 실장님이 수정 예정입니다.', 'important', 1, users.admin, 1],
    ['notice', '감염관리 자체 점검 결과 공유', '지난주 자체 점검 결과 대부분 양호했습니다.\n\n개선할 점\n- 진료실 소독제 개봉일 표기 누락 2건 → 개봉일 꼭 적어 주세요.\n- 멸균 파우치 보관함 문 닫아 두기\n\n다음 점검은 다음 달 첫째 주입니다.', 'normal', 0, users.manager, 3],
    ['notice', '연말 연차 사용 계획 제출 요청', '올해 남은 연차 사용 계획을 이번 달 말까지 연차·휴가 메뉴에서 신청해 주세요. 진료 일정 조정을 위해 겹치는 날은 협의 부탁드립니다.', 'normal', 0, users.manager, 6],
    ['handover', '기공소 보철물 도착 확인 필요', '오후 4시쯤 기공소 택배 도착 예정입니다.\n- 도착하면 기공물 보관함에 넣고 보드에 완료 댓글\n- 미도착 시 내일 오전 기공소에 전화 확인', 'important', 0, users.hyg1, 0],
    ['handover', '2번 유니트체어 석션 약함', '오전 진료 중 2번 체어 석션 흡입력이 약했습니다. 필터 청소 후에도 같으면 장비 점검 이력에 기록하고 업체 AS 요청 부탁드립니다.', 'urgent', 0, users.hyg2, 1],
  ];
  for (const [kind, title, body, importance, pinned, author, daysAgo, visibility = 'shared', includeInKb = 0, archived = 0, dueDate] of posts) {
    const created = at(daysAgo);
    const info = run(
      `INSERT INTO posts (kind, title, body, importance, pinned, due_date, author_id, created_at, updated_at, visibility, include_in_kb, archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      kind,
      title,
      body,
      importance,
      pinned,
      kind === 'handover' ? dueDate || today : null,
      author,
      created,
      created,
      visibility,
      includeInKb,
      archived
    );
    // 일부 직원은 읽은 것으로
    for (const uid of [author, users.manager, users.hyg1].filter(Boolean)) {
      run('INSERT OR IGNORE INTO post_reads (post_id, user_id, read_at) VALUES (?, ?, ?)', info.lastInsertRowid, uid, created);
    }
  }
}

module.exports = {
  name: 'board',
  migrations,
  register,
  aiFeatures,
  dashboard,
  seed,
  resetTables: ['post_reads', 'posts'],
  postVisibility,
  readPostSources,
};
