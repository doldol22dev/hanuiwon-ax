/*
 * 이 파일이 하는 일: 첫 설정과 관리 화면에서 같은 업종·구성 선택칸을 보여 줍니다.
 * b/c는 예약 값이며 실제 제품 연결이나 외부 요청을 만들지 않습니다.
 */
import { html } from '../lib.js';
import { Field, Select, FormGrid } from './form.js';
import { Callout } from './core.js';

export const FEATURE_LABELS = {
  board: '공지·인수인계', checklists: '오픈·마감 체크', comms: '소통 도우미',
  inventory: '재고·구매', documents: '행정·서류', hr: '인사·근무',
  facility: '시설 전체', expenses: '지출·월별 요약', assistant: '원내 AI 도우미',
  'facility.equipment': '장비·점검', 'facility.sterilization': '멸균 회차·BI 기록', 'facility.compliance': '법정 일정',
};

export function ProfileSelection({ value, onChange, fixedIndustry = false }) {
  return html`<div class="stack">
    <${FormGrid}>
      <${Field} label="업종" required hint="업종을 바꾸면 사용 기능은 새 업종의 기본값을 따릅니다. 병원 편집 정보와 기존 기록은 유지됩니다.">
        <${Select} name="industry" value=${value.industry} disabled=${fixedIndustry} onChange=${(e) => onChange({ ...value, industry: e.target.value, features: {} })}
          options=${[{ value: 'dental', label: '치과' }, { value: 'hanuiwon', label: '한의원' }]} />
      </${Field}>
      <${Field} label="구성" required>
        <${Select} name="configuration" value=${value.configuration} onChange=${(e) => onChange({ ...value, configuration: e.target.value })}
          options=${[{ value: 'a', label: 'a · 원내 운영' }]} />
      </${Field}>
    </${FormGrid}>
    <${Callout} kind="info">원내 운영 기능을 사용합니다. 다른 제품과의 연결은 사용하지 않습니다.</${Callout}>
  </div>`;
}
