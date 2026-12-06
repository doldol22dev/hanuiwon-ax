/* 교육 증빙: 기존 이수 기록·공용 서식·검색과 분리한 카드와 비공개 수료증. */
const { gzipSync } = require('node:zlib');
const { all, get, run, tx } = require('../../core/db');
const { v, idParam } = require('../../core/validate');
const { badRequest, notFound, forbidden, HttpError } = require('../../core/errors');
const { requireRole } = require('../../core/auth');
const { audit } = require('../../core/audit');
const { toCsv } = require('../../core/csv');
const time = require('../../core/time');

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_EXPORT_BYTES = 100 * 1024 * 1024;
// 이름 선택 보조일 뿐, 대상·주기·인정 방법을 자동으로 판단하지 않습니다.
const SUGGESTIONS = [
  '개인정보보호 교육', '직장 내 성희롱 예방교육', '직장 내 장애인 인식개선 교육',
  '산업안전보건교육', '퇴직연금 교육', '아동학대 신고의무자 교육',
  '노인학대 신고의무자 교육', '긴급복지 신고의무자 교육',
];
const cardSchema = v.object({
  name: v.string({ min: 1, max: 100, label: '교육명' }),
  dueDate: v.date({ optional: true, label: '제출 기한' }),
  instructions: v.string({ max: 3000, optional: true, default: '', label: '안내' }),
  userIds: v.array(v.id(), { min: 1, max: 500, label: '대상 직원' }),
});
const manager = (user) => user.role === 'admin' || user.role === 'manager';
const fileUrl = (id) => `/api/hr/evidence/files/${id}`;

function readableCard(id, user) {
  const card = get(`SELECT c.* FROM training_evidence_cards c WHERE c.id = ?
    AND (? OR EXISTS(SELECT 1 FROM training_evidence_targets t WHERE t.card_id=c.id AND t.user_id=? AND t.active=1))`,
  id, manager(user), user.id);
  if (!card) throw notFound('교육 증빙 카드');
  return card;
}

function cardView(card, user) {
  const targets = all(`SELECT t.*, u.name AS user_name, u.job_title, f.id AS file_id, f.name AS file_name, f.mime, f.size
    FROM training_evidence_targets t JOIN users u ON u.id=t.user_id
    LEFT JOIN training_evidence_files f ON f.card_id=t.card_id AND f.user_id=t.user_id
    WHERE t.card_id=? AND (? OR (t.user_id=? AND t.active=1)) ORDER BY t.user_id`, card.id, manager(user), user.id);
  return {
    id: card.id, name: card.name, dueDate: card.due_date, instructions: card.instructions,
    createdAt: card.created_at, updatedAt: card.updated_at,
    targets: targets.map((t) => ({
      userId: t.user_id, userName: t.user_name, jobTitle: t.job_title, active: !!t.active,
      completed: !!t.completed, submittedAt: t.submitted_at,
      file: t.file_id ? { id: t.file_id, name: t.file_name, mime: t.mime, size: t.size, url: fileUrl(t.file_id) } : null,
    })),
  };
}

function checkTargets(userIds) {
  if (new Set(userIds).size !== userIds.length) throw badRequest('대상 직원을 중복 없이 골라 주세요.');
  for (const id of userIds) {
    if (!get("SELECT id FROM users WHERE id=? AND status='active'", id)) throw badRequest('재직 중인 대상 직원을 골라 주세요.');
  }
}

function setTargets(cardId, userIds) {
  for (const t of all('SELECT user_id FROM training_evidence_targets WHERE card_id=?', cardId)) {
    if (!userIds.includes(t.user_id)) run('UPDATE training_evidence_targets SET active=0 WHERE card_id=? AND user_id=?', cardId, t.user_id);
  }
  for (const id of userIds) run(`INSERT INTO training_evidence_targets(card_id,user_id) VALUES (?,?)
    ON CONFLICT(card_id,user_id) DO UPDATE SET active=1`, cardId, id);
}

function ownTarget(req) {
  const cardId = idParam(req.params.id);
  // 실장·원장도 제출은 본인 대상만 합니다. 요청에 넣은 타인 ID를 믿지 않습니다.
  if (req.body?.userId !== undefined && req.body.userId !== req.user.id) throw forbidden();
  const target = get('SELECT * FROM training_evidence_targets WHERE card_id=? AND user_id=? AND active=1', cardId, req.user.id);
  if (!target) throw notFound('내 교육 증빙');
  return target;
}

function certificate(body) {
  if (typeof body?.name !== 'string' || body.name.length > 200) throw badRequest('파일 이름을 확인해 주세요.');
  const name = body.name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim();
  const ext = name.split('.').pop().toLowerCase();
  const mime = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[ext];
  if (!mime) throw badRequest('PDF, JPG, PNG 수료증만 올릴 수 있습니다.');
  if (body.mime && body.mime !== mime) throw badRequest('파일 종류와 확장자가 다릅니다.');
  const s = body.data;
  if (typeof s !== 'string' || !s.length) throw badRequest('빈 파일은 올릴 수 없습니다.');
  if (s.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new HttpError(413, '수료증은 20MB 이하로 올려 주세요.');
  if (s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw badRequest('파일 내용이 올바르지 않습니다.');
  const data = Buffer.from(s, 'base64');
  if (!data.length || data.toString('base64') !== s) throw badRequest('파일 내용이 올바르지 않습니다.');
  if (data.length > MAX_FILE_BYTES) throw new HttpError(413, '수료증은 20MB 이하로 올려 주세요.');
  const matches = mime === 'application/pdf' ? data.subarray(0, 5).equals(Buffer.from('%PDF-'))
    : mime === 'image/png' ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255;
  if (!matches) throw badRequest('파일 내용과 확장자가 다릅니다. PDF, JPG, PNG 원본을 골라 주세요.');
  return { name, mime, data, ext };
}

// 표준 USTAR 묶음: 내부 경로는 업로드 이름이 아닌 영문 ID로만 만듭니다.
function archive(entries) {
  const chunks = [];
  for (const { name, data } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'ascii');
    const octal = (value, at, width) => header.write(value.toString(8).padStart(width - 1, '0') + '\0', at, width, 'ascii');
    octal(0o600, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(data.length, 124, 12);
    octal(0, 136, 12);
    header.fill(32, 148, 156);
    header.write('0', 156, 1);
    header.write('ustar\0', 257, 6);
    header.write('00', 263, 2);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function register(r) {
  const managerUp = requireRole('manager');
  r.use('/evidence', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  r.get('/evidence', (req, res) => {
    const rows = all(`SELECT c.* FROM training_evidence_cards c WHERE ?
      OR EXISTS(SELECT 1 FROM training_evidence_targets t WHERE t.card_id=c.id AND t.user_id=? AND t.active=1)
      ORDER BY c.due_date IS NULL, c.due_date, c.id`, manager(req.user), req.user.id);
    res.json({
      rows: rows.map((c) => cardView(c, req.user)),
      staff: manager(req.user) ? all("SELECT id,name,job_title AS jobTitle FROM users WHERE status='active' ORDER BY id") : [],
      suggestions: SUGGESTIONS, maxFileBytes: MAX_FILE_BYTES,
    });
  });

  r.post('/evidence', managerUp, (req, res) => {
    const d = cardSchema.parse(req.body);
    const id = tx(() => {
      checkTargets(d.userIds);
      const at = time.nowIso();
      const cardId = run(`INSERT INTO training_evidence_cards(name,due_date,instructions,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?)`, d.name, d.dueDate, d.instructions, req.user.id, at, at).lastInsertRowid;
      setTargets(cardId, d.userIds);
      audit(req, 'create', 'training_evidence_cards', cardId, '교육 증빙 카드 등록');
      return cardId;
    });
    res.status(201).json(cardView(readableCard(id, req.user), req.user));
  });

  r.put('/evidence/:id', managerUp, (req, res) => {
    const id = idParam(req.params.id);
    const d = cardSchema.partial().parse(req.body);
    tx(() => {
      const old = readableCard(id, req.user);
      if (d.userIds) checkTargets(d.userIds);
      run('UPDATE training_evidence_cards SET name=?,due_date=?,instructions=?,updated_at=? WHERE id=?',
        d.name ?? old.name, 'dueDate' in d ? d.dueDate : old.due_date,
        d.instructions ?? old.instructions, time.nowIso(), id);
      if (d.userIds) setTargets(id, d.userIds);
      audit(req, 'update', 'training_evidence_cards', id, '교육 증빙 카드 수정');
    });
    res.json(cardView(readableCard(id, req.user), req.user));
  });

  r.get('/evidence/export', managerUp, (req, res) => {
    const cardId = req.query.cardId ? idParam(req.query.cardId) : null;
    const userId = req.query.userId ? idParam(req.query.userId) : null;
    if (!cardId && !userId) throw badRequest('교육 또는 직원을 골라 주세요.');
    if (cardId) readableCard(cardId, req.user);
    if (userId && !get('SELECT id FROM users WHERE id=?', userId)) throw notFound('직원');
    const rows = all(`SELECT c.id AS cardId,c.name,c.due_date AS dueDate,t.user_id AS userId,u.name AS userName,
      t.active,t.completed,t.submitted_at AS submittedAt,f.id AS fileId,f.name AS fileName,f.size
      FROM training_evidence_targets t JOIN training_evidence_cards c ON c.id=t.card_id JOIN users u ON u.id=t.user_id
      LEFT JOIN training_evidence_files f ON f.card_id=t.card_id AND f.user_id=t.user_id
      WHERE (? IS NULL OR c.id=?) AND (? IS NULL OR t.user_id=?) ORDER BY c.id,t.user_id`, cardId, cardId, userId, userId);
    if (rows.reduce((sum, row) => sum + (row.size || 0), 0) > MAX_EXPORT_BYTES) {
      throw new HttpError(413, '묶음이 100MB를 넘습니다. 교육이나 직원별로 나눠 내려받아 주세요.');
    }
    const entries = [];
    for (const row of rows) {
      row.targetStatus = row.active ? '대상' : '대상에서 제외됨(보관)';
      row.path = '';
      if (row.fileId) {
        const f = get('SELECT name,data FROM training_evidence_files WHERE id=?', row.fileId);
        row.path = `card-${row.cardId}/user-${row.userId}.${f.name.split('.').pop().toLowerCase()}`;
        entries.push({ name: row.path, data: Buffer.from(f.data) });
      }
    }
    const columns = [
      ['cardId', '교육 ID'], ['name', '교육명'], ['dueDate', '기한'], ['userId', '직원 ID'],
      ['userName', '직원명'], ['targetStatus', '대상 상태'], ['completed', '완료(1/0)'], ['submittedAt', '제출 시각'], ['path', '수료증 경로'],
    ].map(([key, label]) => ({ key, label }));
    entries.unshift({ name: 'status.csv', data: Buffer.from(toCsv(columns, rows)) });
    audit(req, 'export', 'training_evidence_cards', cardId, `교육 증빙 묶음 userId=${userId || ''}`);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="training-evidence.tar.gz"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(archive(entries));
  });

  r.get('/evidence/files/:fileId', (req, res) => {
    const f = get(`SELECT f.* FROM training_evidence_files f
      JOIN training_evidence_targets t ON t.card_id=f.card_id AND t.user_id=f.user_id
      WHERE f.id=? AND (? OR (f.user_id=? AND t.active=1))`, idParam(req.params.fileId), manager(req.user), req.user.id);
    if (!f) throw notFound('수료증');
    const safeName = `certificate-${f.id}.${f.name.split('.').pop().toLowerCase()}`;
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    audit(req, 'download', 'training_evidence_files', f.id, '교육 수료증 내려받기');
    res.send(Buffer.from(f.data));
  });

  r.get('/evidence/:id', (req, res) => res.json(cardView(readableCard(idParam(req.params.id), req.user), req.user)));

  r.patch('/evidence/:id/submission', (req, res) => {
    if (typeof req.body?.completed !== 'boolean') throw badRequest('완료 여부를 선택해 주세요.');
    tx(() => {
      const t = ownTarget(req);
      run('UPDATE training_evidence_targets SET completed=?,submitted_at=? WHERE card_id=? AND user_id=?',
        req.body.completed, time.nowIso(), t.card_id, t.user_id);
      audit(req, 'update', 'training_evidence_cards', t.card_id, `교육 완료 체크 userId=${t.user_id}`);
    });
    res.json(cardView(readableCard(idParam(req.params.id), req.user), req.user));
  });

  r.post('/evidence/:id/file', (req, res) => {
    ownTarget(req); // 큰 파일 내용을 풀기 전에 본인 대상인지 확인합니다.
    const f = certificate(req.body);
    tx(() => {
      const t = ownTarget(req);
      run('DELETE FROM training_evidence_files WHERE card_id=? AND user_id=?', t.card_id, t.user_id);
      const id = run(`INSERT INTO training_evidence_files(card_id,user_id,name,mime,size,data,uploaded_at)
        VALUES (?,?,?,?,?,?,?)`, t.card_id, t.user_id, f.name, f.mime, f.data.length, f.data, time.nowIso()).lastInsertRowid;
      run('UPDATE training_evidence_targets SET submitted_at=? WHERE card_id=? AND user_id=?',
        time.nowIso(), t.card_id, t.user_id);
      audit(req, 'upload', 'training_evidence_files', id, `교육 수료증 등록 cardId=${t.card_id} userId=${t.user_id}`);
    });
    res.status(201).json(cardView(readableCard(idParam(req.params.id), req.user), req.user));
  });
}

/** 명시적인 데모 준비 전용입니다. 마이그레이션·일반 시작에서는 실행하지 않습니다. */
function seedEvidence({ users, today, profile }) {
  if (profile?.industry !== 'hanuiwon') return { seeded: false, cardIds: [] };
  return tx(() => {
    if (get('SELECT id FROM training_evidence_cards LIMIT 1')) return { seeded: false, cardIds: [] };
    const ids = [users.manager, users.hyg1, users.hyg2, users.nurse, users.desk].filter(Boolean);
    if (!ids.length) return { seeded: false, cardIds: [] };
    checkTargets(ids);
    const at = time.nowIso();
    const cardIds = [];
    for (const [i, name] of SUGGESTIONS.slice(0, 3).entries()) {
      const id = run(`INSERT INTO training_evidence_cards(name,due_date,instructions,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?)`, name, time.addDays(today, 14 + i * 7),
      '교육 대상과 인정 과정을 확인해 주세요. 교육 완료 체크와 수료증 제출 현황을 각각 기록합니다.', users.admin, at, at).lastInsertRowid;
      const targets = i === 2 ? ids.slice(0, 2) : ids;
      setTargets(id, targets);
      cardIds.push(id);
      if (i < 2) {
        const uid = targets[i % targets.length];
        const objects = [
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
          '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        ];
        const content = `BT /F1 20 Tf 60 760 Td (Training Certificate) Tj 0 -40 Td /F1 12 Tf (Course ${i + 1} - completed) Tj ET`;
        objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
        let pdf = '%PDF-1.4\n';
        const offsets = [0];
        objects.forEach((object, j) => {
          offsets.push(Buffer.byteLength(pdf));
          pdf += `${j + 1} 0 obj\n${object}\nendobj\n`;
        });
        const xref = Buffer.byteLength(pdf);
        pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
        const data = Buffer.from(pdf);
        run(`INSERT INTO training_evidence_files(card_id,user_id,name,mime,size,data,uploaded_at) VALUES (?,?,?,?,?,?,?)`,
          id, uid, '수료증.pdf', 'application/pdf', data.length, data, at);
        run('UPDATE training_evidence_targets SET completed=1,submitted_at=? WHERE card_id=? AND user_id=?', at, id, uid);
      }
    }
    return { seeded: true, cardIds };
  });
}

module.exports = { register, seedEvidence };
