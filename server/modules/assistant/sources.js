/*
 * 이 파일이 하는 일: 현재 사용자가 읽을 수 있고 검색에 참여한 원본만 읽어
 * 검색 색인과 근거 버전을 같은 사본에서 만듭니다. 원본 식별자는 AI로 보내지 않습니다.
 */
const crypto = require('node:crypto');
const { all, get, tx } = require('../../core/db');
const { assertFeatureAccess } = require('../../core/auth');
const { HttpError, badRequest, notFound } = require('../../core/errors');
const profile = require('../../core/profile');
const { chunkText, buildIndex, search, bestSentences } = require('./search');

const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
let dbGeneration = crypto.randomUUID();
let cache = { key: null, index: null };

function invalidateSearchSources() {
  dbGeneration = crypto.randomUUID();
  cache = { key: null, index: null };
}

/** DB 세대뿐 아니라 같은 역할의 다른 사람과 같은 시각의 편집도 구분합니다. */
function readSearchCorpus(user) {
  return tx(() => {
    const current = user && get("SELECT id, role FROM users WHERE id = ? AND status = 'active'", user.id);
    assertFeatureAccess({ minRole: 'staff' }, current);
    const capabilities = profile.profileView().features;
    if (!capabilities.assistant) throw notFound('기능');
    const records = [];
    const docs = all('SELECT * FROM kb_docs WHERE active = 1 ORDER BY id');
    const chunks = all('SELECT c.* FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id WHERE d.active = 1 ORDER BY c.doc_id, c.idx, c.id');
    for (const row of docs) {
      const own = chunks.filter((c) => c.doc_id === row.id);
      records.push({
        kind: 'kb', id: row.id, row,
        version: hash({ row, chunks: own.map((c) => [c.id, c.doc_id, c.idx, c.heading, c.text]) }),
        content: row.content,
        paragraphs: own.map((c) => ({ section: 'content', index: c.idx, heading: c.heading || '', text: c.text, key: `kb:${c.id}` })),
      });
    }
    if (capabilities.documents) {
      const documents = require('../documents');
      for (const row of documents.readDocumentSources(current)) {
        const kind = row.type;
        const paragraphs = kind === 'minutes'
          ? documents.minutesSourceText(row).flatMap((p) => p.section === 'action' ? [{ ...p, heading: '회의 할 일' }]
            : chunkText(p.text).map((c, index) => ({ ...c, section: p.section, index })))
          : chunkText(row.content).map((c, index) => ({ ...c, section: 'content', index }));
        records.push({ kind, id: row.id, row, version: hash({ row, chunks: [] }), paragraphs,
          content: kind === 'minutes' ? paragraphs.map((p) => p.text).join('\n\n') : row.content });
      }
    }
    if (capabilities.board) {
      for (const row of require('../board').readPostSources(current)) {
        records.push({ kind: 'post', id: row.id, row, version: hash({ row, chunks: [] }), content: row.body,
          paragraphs: chunkText(row.body).map((c, index) => ({ ...c, section: 'body', index })) });
      }
    }
    records.sort((a, b) => a.kind.localeCompare(b.kind, 'en') || a.id - b.id);
    const accessKey = hash([current.id, current.role, capabilities, records.map((r) => [r.kind, r.id, r.row.visibility || 'shared', r.row.created_by ?? r.row.author_id ?? null, r.row.active ?? r.row.include_in_kb])]);
    const corpusVersion = hash(records.map((r) => [r.kind, r.id, r.version]));
    return { instanceId: require('../../core/config').config.instanceId, dbGeneration, accessKey, corpusVersion, records };
  });
}

function sourceChunks(corpus) {
  return corpus.records.flatMap((r) => r.paragraphs.map((p) => ({
    kind: r.kind, id: r.id, docRef: `${r.kind}:${r.id}`,
    key: p.key || (r.kind === 'doc' ? `doc:${r.id}:${p.index}` : `${r.kind}:${r.id}:${p.section}:${p.index}`),
    version: r.version, paragraph: { section: p.section, index: p.index },
    title: r.row.title, heading: p.heading || '', text: p.text,
  })));
}

function getIndex(user, corpus = readSearchCorpus(user)) {
  const key = JSON.stringify([corpus.instanceId, corpus.dbGeneration, corpus.accessKey, corpus.corpusVersion]);
  if (cache.key !== key) cache = { key, index: buildIndex(sourceChunks(corpus)) };
  return cache.index;
}

function findSources(question, user, limit = 5, corpus = readSearchCorpus(user)) {
  return search(getIndex(user, corpus), question, { limit }).map((h, index) => {
    const { key, ...chunk } = h.chunk;
    return { n: index + 1, ...chunk, chunkRef: key,
      snippet: (bestSentences(chunk.text, question, 2).join(' ') || chunk.text).slice(0, 220),
      score: Math.round(h.score * 100) / 100 };
  });
}

function sourceDescriptor({ n, kind, id, docRef, chunkRef, version, paragraph }) {
  return { n, kind, id, docRef, chunkRef, version, paragraph };
}

function currentSource(query, user) {
  const { docRef, chunkRef, version } = query;
  if (Object.keys(query).some((k) => !['docRef', 'chunkRef', 'version'].includes(k)) ||
      typeof docRef !== 'string' || !/^(kb|doc|post|minutes):[1-9]\d*$/.test(docRef) ||
      typeof chunkRef !== 'string' || chunkRef.length > 150 ||
      typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version)) throw badRequest('출처 주소의 형식이 올바르지 않습니다.');
  const corpus = readSearchCorpus(user);
  const record = corpus.records.find((r) => `${r.kind}:${r.id}` === docRef);
  if (!record) throw notFound('출처');
  if (record.version !== version) throw new HttpError(409, '원문이 바뀌었습니다. 다시 질문해 주세요.');
  const chunk = sourceChunks({ records: [record] }).find((c) => c.key === chunkRef);
  if (!chunk) throw badRequest('문단 주소가 원문과 일치하지 않습니다.');
  const { key, text, ...source } = chunk;
  return { source: { ...source, chunkRef: key, snippet: text.slice(0, 220) }, content: record.content,
    href: record.kind === 'kb' ? null : `#/${{ doc: 'documents', minutes: 'minutes', post: 'board' }[record.kind]}/${record.id}` };
}

module.exports = { readSearchCorpus, getIndex, findSources, sourceDescriptor, currentSource, invalidateSearchSources };
