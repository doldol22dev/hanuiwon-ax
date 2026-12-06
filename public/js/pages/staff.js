/*
 * 이 파일이 하는 일: 기존 사용자를 선택해 직원 양식을 저장하고 비상연락망을 출력합니다.
 * Layout: 기존 stack/Card/FormGrid 사용. 본문 스크롤을 유지하고 좁은 화면은 한 열로 접습니다.
 */
import { html, useState, todayStr } from '../lib.js';
import { api } from '../api.js';
import { can, toast } from '../store.js';
import { useCatalog, catalogOptions } from '../catalogs.js';
import {
  PageHeader, Card, Button, Field, Input, Select, Textarea, FormGrid, useForm,
  useApi, Loading, ErrorState, EmptyState, Modal, printModal,
} from '../ui/index.js';

function StaffForm({ staff, onSaved }) {
  const jobs = useCatalog('staff.jobtitle');
  const f = useForm({
    name: staff.name,
    jobTitle: staff.jobTitle || '',
    hireDate: staff.hireDate || '',
    phone: staff.phone || '',
    address: staff.address || '',
    birthDate: staff.birthDate || '',
  });
  const save = f.submit(async (values) => {
    const saved = await api.patch(`/hr/staff/${staff.id}`, {
      ...values,
      hireDate: values.hireDate || null,
      phone: values.phone || null,
      address: values.address || null,
      birthDate: values.birthDate || null,
    });
    onSaved(saved);
    toast.success('직원 양식을 저장했습니다.');
  });
  return html`<${Card} title="직원 양식">
    <form class="stack" onSubmit=${save}>
      <p class="small muted">이름·직종·입사일은 연결된 사용자 계정에도 함께 반영됩니다.</p>
      <${FormGrid}>
        <${Field} label="이름" required error=${f.errors.name}>
          <${Input} ...${f.bind('name')} required maxlength="30" autocomplete="off" />
        </${Field}>
        <${Field} label="직종" required error=${f.errors.jobTitle}>
          <${Select} ...${f.bind('jobTitle')} required
            options=${catalogOptions(jobs.rows, staff.jobTitleCatalog)} placeholder="직종 선택" />
        </${Field}>
        <${Field} label="입사일" error=${f.errors.hireDate}>
          <${Input} ...${f.bind('hireDate')} type="date" />
        </${Field}>
        <${Field} label="개인 연락처" error=${f.errors.phone}>
          <${Input} ...${f.bind('phone')} type="tel" maxlength="30" placeholder="예: 010-1234-5678" autocomplete="off" />
        </${Field}>
        <${Field} label="주소" full error=${f.errors.address}>
          <${Textarea} ...${f.bind('address')} rows=${2} maxlength="300" autocomplete="off" />
        </${Field}>
        <${Field} label="생년월일" error=${f.errors.birthDate}>
          <${Input} ...${f.bind('birthDate')} type="date" max=${todayStr()} />
        </${Field}>
      </${FormGrid}>
      ${jobs.error ? html`<${ErrorState} error=${jobs.error} onRetry=${jobs.reload} />` : null}
      <div class="row end">
        <${Button} type="submit" variant="primary" icon="check" loading=${f.busy} disabled=${jobs.loading || !!jobs.error}>저장</${Button}>
      </div>
    </form>
  </${Card}>`;
}

function ContactsModal({ onClose }) {
  const contacts = useApi('/hr/staff/contacts');
  return html`<${Modal} open=${true} title="비상연락망" size="lg" printKeep=${true} onClose=${onClose}
    footer=${html`<${Button} onClick=${onClose}>닫기</${Button}>
      <${Button} icon="printer" onClick=${printModal} disabled=${contacts.loading || !!contacts.error || !contacts.data?.rows.length}>출력</${Button}>`}>
    ${contacts.loading ? html`<${Loading} />` : contacts.error ? html`<${ErrorState} error=${contacts.error} onRetry=${contacts.reload} />`
      : html`<div class="stack">
        <h2>비상연락망</h2>
        ${contacts.data?.rows.length ? html`<div class="table-wrap"><table class="table">
          <caption class="sr-only">재직 직원 개인 연락처</caption>
          <thead><tr><th scope="col">이름</th><th scope="col">직종</th><th scope="col">개인 연락처</th></tr></thead>
          <tbody>${contacts.data.rows.map((row, index) => html`<tr key=${index}>
            <td>${row.name}</td><td>${row.jobTitle || '—'}</td><td>${row.phone || '—'}</td>
          </tr>`)}</tbody>
        </table></div>` : html`<${EmptyState} title="재직 직원이 없습니다" />`}
      </div>`}
  </${Modal}>`;
}

function StaffManagement() {
  const staff = useApi('/hr/staff');
  const [selectedId, setSelectedId] = useState('');
  const [contactsOpen, setContactsOpen] = useState(false);
  const selected = staff.data?.rows.find((row) => row.id === Number(selectedId));
  const saved = (row) => staff.setData((data) => ({
    ...data, rows: data.rows.map((current) => current.id === row.id ? row : current),
  }));
  return html`<div class="stack hr-staff-page">
    <${PageHeader} title="직원관리" desc="대표원장만 직원 양식과 개인 연락처를 열람·수정할 수 있습니다."
      actions=${html`<${Button} icon="printer" onClick=${() => setContactsOpen(true)}>비상연락망</${Button}>`} />
    ${staff.loading ? html`<${Loading} />` : staff.error ? html`<${ErrorState} error=${staff.error} onRetry=${staff.reload} />`
      : !staff.data?.rows.length ? html`<${EmptyState} title="등록된 사용자가 없습니다" desc="관리 메뉴의 사용자·권한에서 계정을 먼저 등록해 주세요." />`
      : html`<${Card} title="직원 선택">
          <${Field} label="기존 사용자 계정">
            <${Select} value=${selectedId} onChange=${(event) => setSelectedId(event.target.value)} placeholder="직원을 선택해 주세요"
              options=${staff.data.rows.map((row) => ({
                value: row.id, label: `${row.name} · ${row.jobTitleCatalog?.name || '직종 미지정'}${row.status !== 'active' ? ' (비활성)' : ''}`,
              }))} />
          </${Field}>
        </${Card}>`}
    ${selected ? html`<${StaffForm} key=${selected.id} staff=${selected} onSaved=${saved} />` : null}
    ${contactsOpen ? html`<${ContactsModal} onClose=${() => setContactsOpen(false)} />` : null}
  </div>`;
}

export default function StaffPage() {
  if (!can('admin')) return html`<${EmptyState} title="대표원장만 볼 수 있습니다" />`;
  return html`<${StaffManagement} />`;
}
