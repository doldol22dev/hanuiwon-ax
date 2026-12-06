/* 이 파일이 하는 일: 분류 화면의 모듈 문법과 실제 htm 링크의 권한·이동 주소를 브라우저 없이 확인합니다. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../public/js');

test('변경한 분류 화면 모듈과 공통 링크의 문법이 올바르다', () => {
  for (const name of ['catalogs', 'comms', 'inventory', 'vendors', 'forms', 'training', 'equipment', 'compliance', 'assistant', 'onboarding', 'expenses']) {
    assert.doesNotThrow(() => new vm.SourceTextModule(fs.readFileSync(path.join(root, 'pages', name + '.js'), 'utf8')));
  }
});

test('실제 htm 링크는 직원에게 숨겨지고 실장에게 정확한 분류 주소를 제공한다', async () => {
  const vendor = new vm.SourceTextModule(fs.readFileSync(path.resolve(root, '../vendor/preact-htm.js'), 'utf8'));
  await vendor.link(() => { throw new Error('독립 vendor 파일이어야 합니다.'); });
  await vendor.evaluate();
  const lib = new vm.SyntheticModule(['html'], function () { this.setExport('html', vendor.namespace.html); });
  let manager = false;
  const store = new vm.SyntheticModule(['can'], function () { this.setExport('can', () => manager); });
  const component = new vm.SourceTextModule(fs.readFileSync(path.join(root, 'ui/category-manage.js'), 'utf8'));
  await component.link((specifier) => specifier === '../lib.js' ? lib : store);
  await component.evaluate();
  const { CategoryManageLink } = component.namespace;
  assert.equal(CategoryManageLink({ scope: 'inventory.item' }), null);
  manager = true;
  for (const scope of ['comms.script', 'comms.message', 'inventory.item', 'inventory.vendor', 'documents.file', 'hr.training', 'staff.jobtitle', 'facility.equipment', 'facility.compliance', 'assistant.document']) {
    const link = CategoryManageLink({ scope });
    assert.equal(link.type, 'a');
    assert.equal(link.props.href, '#/catalogs?scope=' + encodeURIComponent(scope));
  }
});
