/*
 * 이 파일은 읽을 수 있는 문서만 SQL에서 먼저 고르고 회의록의 기한 뜻을 검색 문장으로 보존합니다.
 */
const { all } = require('../../core/db');
const { hasRole } = require('../../core/auth');
const { forbidden } = require('../../core/errors');
const { normalizeDue, dueLabel } = require('./due');

/** SQL alias는 d로 고정합니다. 호출자는 로그인·기능 검사를 먼저 마쳐야 합니다. */
function documentVisibility(user) {
  if (!user || !hasRole(user, 'staff')) throw forbidden();
  return { sql: "(d.visibility = 'shared' OR d.created_by = :docMe OR :docManager = 1)", params: { docMe: user.id, docManager: hasRole(user, 'manager') ? 1 : 0 } };
}

function readDocumentSources(user) {
  const access = documentVisibility(user);
  return all(`SELECT d.* FROM documents d WHERE d.type IN ('doc','minutes') AND d.include_in_kb = 1 AND ${access.sql} ORDER BY d.type,d.id`, access.params);
}

/** 각 action은 배열 위치 하나를 유지하며, 저장된 날짜를 새 정책으로 재계산하지 않습니다. */
function minutesSourceText(row) {
  const paragraphs = [];
  if (row.content) paragraphs.push({ section: 'content', index: 0, text: row.content });
  if (row.summary) paragraphs.push({ section: 'summary', index: 0, text: row.summary });
  let items = [];
  try { items = JSON.parse(row.action_items || '[]'); } catch { /* 기존 손상 JSON은 본문·요약만 제공합니다. */ }
  if (Array.isArray(items)) items.forEach((item, index) => {
    const due = normalizeDue(item, { baseDate: row.meeting_date });
    paragraphs.push({ section: 'action', index, text: `${item.task || ''}\n담당: ${item.owner || '미정'}\n기한: ${dueLabel(due)}\n기준일: ${due.baseDate} (${due.timeZone})${due.policyVersion ? ` · 정책 ${due.policyVersion}` : ''}\n상태: ${item.done ? '완료' : '미완료'}` });
  });
  return paragraphs;
}

module.exports = { documentVisibility, readDocumentSources, minutesSourceText };
