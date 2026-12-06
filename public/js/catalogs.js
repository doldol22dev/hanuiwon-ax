/* 이 파일이 하는 일: 분류 ID를 유지하면서 현재 이름과 보관된 기존 선택을 화면에 표시합니다. */
import { api } from './api.js';
import { useApi } from './ui/index.js';
export function catalogUrl(scope, { includeArchived = false } = {}) {
  return `/catalogs/${encodeURIComponent(scope)}${includeArchived ? '?includeArchived=1' : ''}`;
}
export function useCatalog(scope, options = {}) {
  const state = useApi(catalogUrl(scope, options));
  return { ...state, rows: state.data?.scope === scope ? state.data.rows : [] };
}
export async function loadCatalog(scope, options = {}) {
  return (await api.get(catalogUrl(scope, options))).rows;
}
export function catalogName(descriptor, fallback = '') {
  return descriptor?.name ?? fallback ?? '';
}
export function catalogOptions(rows, current = null) {
  const choices = rows.filter((r) => r.active);
  if (current && !choices.some((r) => String(r.id) === String(current.id))) choices.push(current);
  return choices.map((r) => ({ value: r.id, label: `${r.name ?? '미지정'}${!r.known ? ' (과거 값)' : !r.active ? ' (보관)' : ''}` }));
}
