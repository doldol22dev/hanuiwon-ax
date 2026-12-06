/* 이 파일이 하는 일: 한의원 리뷰 예시의 HTTP 전달·비저장과 화면의 상황 선택·입력·복사를 확인합니다. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startServer, Client } = require('./helpers');
const { HANUIWON_REVIEW_TEMPLATES } = require('../server/modules/comms/seed');
const db = require('../server/core/db');
let s;
before(async () => {
  s = await startServer();
  s.admin = new Client(s.base);
  await s.admin.setupAdmin({ profile: { configVersion: 1, industry: 'hanuiwon', configuration: 'a', features: {} } });
});
after(async () => s && s.close());

test('meta는 로그인한 한의원에 9상황·27답글을 전달하며 조회·검사는 저장하지 않는다', async () => {
  assert.equal((await new Client(s.base).get('/api/comms/meta')).status, 401);
  const tables = ['call_scripts', 'message_templates', 'documents', 'kb_docs', 'audit_logs'];
  const snapshot = () => JSON.stringify(tables.map((table) => db.all(`SELECT * FROM ${table} ORDER BY id`)));
  const before = snapshot();
  const meta = await s.admin.get('/api/comms/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.data.reviewTemplates, HANUIWON_REVIEW_TEMPLATES);
  assert.equal(meta.data.reviewTemplates.length, 9);
  assert.equal(meta.data.reviewTemplates.flatMap((x) => x.replies).length, 27);
  const checked = await s.admin.post('/api/comms/check-reply', { text: meta.data.reviewTemplates[0].replies[0].text });
  assert.equal(checked.status, 200);
  assert.equal(snapshot(), before);
  const settings = require('../server/core/settings');
  const old = settings.getSetting('profile');
  try {
    settings.setSetting('profile', { ...old, industry: 'dental' });
    assert.deepEqual((await s.admin.get('/api/comms/meta')).data.reviewTemplates, []);
  } finally { settings.setSetting('profile', old); }
});

test('상황 선택으로 답글이 바뀌고 복사·입력 적용은 AI 실행이나 저장을 호출하지 않는다', async () => {
  const root = path.resolve(__dirname, '../public');
  const vendor = new vm.SourceTextModule(fs.readFileSync(path.join(root, 'vendor/preact-htm.js'), 'utf8'));
  await vendor.link(() => { throw new Error('독립 vendor 파일이어야 합니다.'); });
  await vendor.evaluate();
  let cursor = 0, resetCount = 0, runCount = 0, copied;
  const states = [];
  const useState = (initial) => {
    const index = cursor++;
    if (!(index in states)) states[index] = initial;
    return [states[index], (value) => { states[index] = value; }];
  };
  const unexpected = () => { throw new Error('예시 선택에서는 네트워크·저장을 호출하면 안 됩니다.'); };
  const ai = { reset: () => resetCount++, run: () => runCount++, busy: false, error: null, result: null };
  const bindings = {
    '../lib.js': { html: vendor.namespace.html, useState, useEffect: unexpected, useRef: unexpected, fmtRelative: unexpected, toQuery: unexpected, smsBytes: unexpected, cx: unexpected },
    '../api.js': { api: { post: unexpected, patch: unexpected, get: unexpected } },
    '../router.js': { setQuery: unexpected },
    '../catalogs.js': { catalogOptions: unexpected, catalogName: unexpected },
    '../ui/category-manage.js': { CategoryManageLink: 'CategoryManageLink' },
    '../store.js': { can: () => true, toast: {}, confirmDialog: unexpected },
  };
  const names = ['PageHeader', 'Card', 'Button', 'IconButton', 'Badge', 'Icon', 'Tabs', 'Seg', 'Modal', 'Field', 'Input', 'Textarea', 'Select', 'Checkbox', 'FormGrid', 'SearchInput', 'Loading', 'ErrorState', 'EmptyState', 'Menu', 'Progress', 'Callout', 'Markdown', 'PiiBanner', 'AiResult', 'AiButton', 'AiRequestInfo', 'AiResultMeta'];
  bindings['../ui/index.js'] = {
    ...Object.fromEntries(names.map((name) => [name, name])),
    useApi: () => ({ data: { tones: ['정중', '따뜻', '간결'], reviewTemplates: HANUIWON_REVIEW_TEMPLATES } }),
    useForm: unexpected, stripMarkdown: unexpected,
    copyText: (text) => { copied = text; }, useAI: () => ai,
  };
  const module = new vm.SourceTextModule(fs.readFileSync(path.join(root, 'js/pages/comms.js'), 'utf8'));
  await module.link((specifier) => {
    const values = bindings[specifier];
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [name, value] of Object.entries(values)) this.setExport(name, value);
    });
  });
  await module.evaluate();
  const nodes = (node) => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === 'object' ? [node, ...nodes(node.props?.children)] : [];
  const page = module.namespace.default({ route: { query: { tab: 'review' } } });
  const tab = nodes(page).find((node) => typeof node.type === 'function' && node.type.name === 'ReviewTab');
  const render = () => { cursor = 0; return nodes(tab.type(tab.props)); };
  let tree = render();
  const select = tree.find((node) => node.type === 'Select');
  assert.equal(select.props.options.length, 9);
  const chosen = HANUIWON_REVIEW_TEMPLATES[8];
  select.props.onChange({ target: { value: chosen.id } });
  tree = render();
  const copy = tree.filter((node) => node.type === 'Button' && node.props.icon === 'copy');
  assert.equal(copy.length, 3);
  copy[2].props.onClick();
  assert.equal(copied, chosen.replies[2].text);
  const apply = tree.find((node) => node.type === 'Button' && !node.props.icon);
  apply.props.onClick();
  assert.equal(states[0], chosen.review);
  assert.equal(states[1], chosen.rating);
  assert.equal(resetCount, 1);
  assert.equal(runCount, 0);
  assert.ok(tree.some((node) => node.type === 'AiRequestInfo' && node.props.ai === ai));
  assert.ok(tree.some((node) => node.type === 'AiButton' && node.props.ai === ai));
});
