/* 이 파일이 하는 일: 업무별 기능·역할을 먼저 검사한 뒤 분류 목록과 관리 API를 제공합니다. */
const store = require('./store');
const { requireRole } = require('../../core/auth');
const { notFound } = require('../../core/errors');
const profile = require('../../core/profile');
const { audit } = require('../../core/audit');
function scopeGuard(req, res, next) {
  const feature = store.SCOPE_FEATURES[req.params.scope];
  if (!feature) throw notFound('분류 목록');
  return profile.guard(feature)(req, res, next);
}
function register(r) {
  r.get('/:scope', scopeGuard, (req, res, next) => {
    if (req.params.scope === 'expenses.category') return requireRole('manager')(req, res, next);
    next();
  }, (req, res) => res.json({ scope: req.params.scope, rows: store.list(req.params.scope, { includeArchived: req.query.includeArchived === '1' }) }));
  r.post('/:scope', requireRole('manager'), scopeGuard, (req, res) => {
    const row = store.create(req.params.scope, req.body);
    audit(req, 'create', 'catalog_entries', row.id, '분류 추가');
    res.status(201).json(row);
  });
  r.patch('/:scope/:id', requireRole('manager'), scopeGuard, (req, res) => {
    const row = store.update(req.params.scope, req.params.id, req.body);
    audit(req, 'update', 'catalog_entries', row.id, '분류 수정');
    res.json(row);
  });
  r.delete('/:scope/:id', requireRole('manager'), scopeGuard, (req, res) => {
    const row = store.remove(req.params.scope, req.params.id);
    audit(req, 'delete', 'catalog_entries', row.id, '분류 삭제');
    res.json({ ok: true });
  });
}
module.exports = {
  name: 'catalogs',
  migrations: [...require('./migrations'), {
    // 기본 ID 삭제 이력만 남겨, 재시작 bootstrap이 삭제한 기본 분류를 다시 만들지 않게 합니다.
    id: 'catalogs_002',
    up: `CREATE TABLE catalog_deletions (
      scope TEXT NOT NULL,
      id TEXT NOT NULL,
      PRIMARY KEY(scope,id)
    );`,
  }, {
    id: 'catalogs_003',
    up: `ALTER TABLE catalog_entries ADD COLUMN icon TEXT;
      ALTER TABLE catalog_entries ADD COLUMN writing_format TEXT;`,
  }],
  register, resetTables: [], ...store,
};
