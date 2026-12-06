/* 이 파일이 하는 일: 지출 외 업무 분류 11계열을 한 표에 보관합니다. */
module.exports = [{
  id: 'catalogs_001',
  up: `CREATE TABLE catalog_entries (
    scope TEXT NOT NULL,
    id TEXT NOT NULL,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    PRIMARY KEY(scope,id),
    UNIQUE(scope,name)
  );`,
}];
