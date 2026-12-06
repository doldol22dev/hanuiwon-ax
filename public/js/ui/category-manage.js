/* 이 파일이 하는 일: 여러 업무 화면에서 해당 업무의 분류 관리로 바로 이동합니다. */
import { html } from '../lib.js';
import { can } from '../store.js';

export function CategoryManageLink({ scope, label = '분류 관리' }) {
  return can('manager')
    ? html`<a class="btn" href=${`#/catalogs?scope=${encodeURIComponent(scope)}`}>${label}</a>`
    : null;
}
