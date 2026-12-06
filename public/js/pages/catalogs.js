/* 이 파일이 하는 일: 실장 이상이 업무별 분류의 이름·순서·보관을 관리합니다. */
import { html, useState } from '../lib.js';
import { api } from '../api.js';
import { setQuery } from '../router.js';
import { can, enabled, toast, confirmDialog } from '../store.js';
import { useCatalog, catalogUrl } from '../catalogs.js';
import { KINDS, kindMeta } from './documents.js';
import { PageHeader, Card, Button, Badge, Field, Input, Select, Modal, Callout, Icon, useForm, Loading, ErrorState, EmptyState } from '../ui/index.js';

const SCOPES = [
  ['comms.script', '전화 응대', 'comms'], ['comms.message', '안내 문자', 'comms'],
  ['inventory.item', '재고 품목', 'inventory'], ['inventory.vendor', '거래처', 'inventory'],
  ['documents.kind', '작성 문서', 'documents'], ['documents.file', '서식 파일', 'documents'],
  ['hr.training', '교육', 'hr'], ['staff.jobtitle', '직원 직종', 'admin'],
  ['facility.equipment', '장비', 'facility.equipment'], ['facility.compliance', '법정 일정', 'facility.compliance'],
  ['assistant.document', '도우미 참고 문서', 'assistant'], ['expenses.category', '지출', 'expenses'],
];
function Editor({ scope, item, onClose, onSaved }) {
  const isKind = scope === 'documents.kind';
  const f = useForm({ name: item?.name || '', sort: item?.sort ?? '',
    icon: item?.icon || 'file-text', writingFormat: item?.writingFormat || '기타' });
  const save = f.submit(async (v) => {
    const data = { name: v.name, ...(v.sort !== '' ? { sort: Number(v.sort) } : {}) };
    if (isKind) Object.assign(data, { icon: v.icon, writingFormat: v.writingFormat });
    if (item) await api.patch(`${catalogUrl(scope)}/${encodeURIComponent(item.id)}`, data);
    else await api.post(catalogUrl(scope), data);
    toast.success('분류를 저장했습니다.');
    onSaved();
  });
  return html`<${Modal} open=${true} title=${item ? '분류 수정' : '분류 추가'} onClose=${onClose} busy=${f.busy}
    footer=${html`<${Button} style=${{ minHeight: 44 }} onClick=${onClose}>취소</${Button}><${Button} style=${{ minHeight: 44 }} variant="primary" loading=${f.busy} onClick=${save}>저장</${Button}>`}>
    <form class="stack" onSubmit=${save}>
      <${Field} label="분류 이름" required error=${f.errors.name}><${Input} style=${{ minHeight: 44 }} ...${f.bind('name')} maxlength="30" placeholder="예: 침구실 장비" /></${Field}>
      <${Field} label="순서" error=${f.errors.sort} hint="0~999. 작은 숫자가 먼저 보입니다. 비우면 마지막에 추가합니다.">
        <${Input} style=${{ minHeight: 44 }} type="number" min="0" max="999" step="1" ...${f.bind('sort')} placeholder="예: 10" />
      </${Field}>
      ${isKind ? html`
        <${Field} label="아이콘" hint="문서 종류 카드와 문서 목록에 표시합니다.">
          <div class="row"><${Icon} name=${f.values.icon} />
            <${Select} aria-label="아이콘" ...${f.bind('icon')} options=${KINDS.map(k => ({ value: k.icon, label: `${k.value} 아이콘` }))} />
          </div>
        </${Field}>
        <${Field} label="기본 작성 형식" hint="AI 초안의 구성과 입력 예시를 정합니다. 기존 문서 본문은 바뀌지 않습니다.">
          <${Select} aria-label="기본 작성 형식" ...${f.bind('writingFormat')} options=${KINDS.map(k => ({ value: k.value, label: k.value }))} />
        </${Field}>
      ` : null}
      <${Callout} kind="info">이름을 바꾸거나 보관해도 기존 기록의 분류 ID와 의미는 유지됩니다.</${Callout}>
    </form>
  </${Modal}>`;
}
export default function CatalogsPage({ route }) {
  const choices = SCOPES.filter(([, , feature]) => feature === 'admin' || enabled(feature));
  const scope = route.query.scope || choices[0]?.[0] || 'staff.jobtitle';
  const state = useCatalog(scope, { includeArchived: true });
  const [editing, setEditing] = useState(null);
  if (!can('manager')) return html`<${Callout} kind="warn">분류 관리는 원장·실장만 사용할 수 있습니다.</${Callout}>`;
  const toggle = async (row) => {
    try {
      await api.patch(`${catalogUrl(scope)}/${encodeURIComponent(row.id)}`, { active: !row.active });
      toast.success(row.active ? '보관했습니다. 새 기록에서는 선택할 수 없습니다.' : '다시 사용합니다.');
      state.reload();
    } catch (e) { toast.error(e.message); }
  };
  const remove = async (row) => {
    if (!(await confirmDialog({ title: `"${row.name}" 분류를 삭제할까요?`, message: '기록에서 쓰는 분류는 삭제할 수 없습니다. 더 쓰지 않으려면 보관하세요.', danger: true, confirmText: '삭제' }))) return;
    try {
      await api.del(`${catalogUrl(scope)}/${encodeURIComponent(row.id)}`);
      toast.success('분류를 삭제했습니다.');
      state.reload();
    } catch (e) { toast.error(e.message); }
  };
  return html`
    <${PageHeader} title="업무 분류 관리" desc="업무별로 쓰는 분류 이름과 순서, 새 입력에서 사용할지를 정합니다."
      actions=${html`<${Button} style=${{ minHeight: 44 }} variant="primary" icon="plus" onClick=${() => setEditing({})}>분류 추가</${Button}>`} />
    <${Card}>
      <${Field} label="관리할 업무"><${Select} style=${{ minHeight: 44 }} aria-label="관리할 업무" value=${scope}
        onChange=${(e) => { setEditing(null); setQuery({ scope: e.target.value }); }}
        options=${choices.map(([value, label]) => ({ value, label }))} /></${Field}>
      <${Callout} kind="info">보관한 분류는 과거 기록에서 계속 볼 수 있습니다. 직종을 바꿔도 직원의 권한은 바뀌지 않습니다.
        ${scope === 'expenses.category' ? html` <a href="#/expenses?tab=categories">지출 색·키워드 관리</a>` : null}
        ${scope === 'documents.kind' ? html` <a href="#/documents">AI 문서 작성으로 돌아가기</a>` : null}
      </${Callout}>
    </${Card}>
    <${Card} title="분류 목록" sub=${`${state.rows.length}개`} flush>
      ${state.error ? html`<${ErrorState} error=${state.error} onRetry=${state.reload} />`
        : state.loading && !state.data ? html`<${Loading} rows=${5} />`
        : !state.rows.length ? html`<${EmptyState} icon="tag" title="분류가 없습니다" desc="분류 추가로 첫 항목을 만드세요." />`
        : html`<div class="list">${state.rows.map((row) => html`<div class="list-item" key=${row.id}>
          <div class="grow" style=${{ minWidth: 0 }}><div class="list-title" style=${{ overflowWrap: 'anywhere' }}>${row.name} ${!row.active ? html`<${Badge}>보관됨</${Badge}>` : null}</div>
            <div class="list-meta">순서 ${row.sort}${scope === 'documents.kind' ? html` · <${Icon} name=${kindMeta(row.id, row).icon} /> 기본 형식: ${row.writingFormat}` : null}</div></div>
          <${Button} style=${{ minHeight: 44 }} onClick=${() => setEditing(row)}>수정</${Button}>
          <${Button} style=${{ minHeight: 44 }} onClick=${() => toggle(row)}>${row.active ? '보관' : '복구'}</${Button}>
          <${Button} variant="danger" style=${{ minHeight: 44 }} onClick=${() => remove(row)}>삭제</${Button}>
        </div>`)}</div>`}
    </${Card}>
    ${editing ? html`<${Editor} key=${scope + (editing.id || 'new')} scope=${scope} item=${editing.id ? editing : null}
      onClose=${() => setEditing(null)} onSaved=${() => { setEditing(null); state.reload(); }} />` : null}
  `;
}
