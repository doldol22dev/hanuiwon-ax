const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const pii = require('../server/ai/pii');
const ai = require('../server/ai/service');
const { callProvider } = require('../server/ai/providers');
const { getSetting, setSetting } = require('../server/core/settings');
const { all, get, run } = require('../server/core/db');
const { startServer, makeUser } = require('./helpers');

let server;
let req;
const tokenRe = /\[\[DXP:[a-f0-9]{48}:(?:NAME|CHART):[1-9]\d*\]\]/g;
const source = Object.freeze({
  text: '환자명: 홍가람\n차트번호: aB-00017\n환자명: 박다온\n차트번호: AB-00018',
  title: '홍가람_회의록',
  filename: '홍가람_aB-00017.txt',
});

before(async () => {
  server = await startServer({ demo: true });
  const { id, client } = await makeUser(server.admin, { name: '사용자대역', role: 'staff', username: 'egress' });
  req = { headers: { cookie: client.cookie }, user: { id, name: '사용자대역', role: 'staff', level: 999 } };
});
after(async () => {
  await server.close();
  assert.equal(fs.existsSync(server.dataDir), false);
  console.log('P3_EGRESS_CLEANUP_OK');
});

function feature(overrides = {}) {
  return {
    key: 'board.egress',
    build(input, ctx) {
      return {
        system: `${ctx.baseSystem}\n${source.text}\n${source.filename}`,
        messages: [
          { role: 'user', content: input.text },
          { role: 'assistant', content: `${source.title}\n${source.text}` },
          // The metadata is actually shipped inside serialized content, not asserted on a helper.
          { role: 'user', content: JSON.stringify(source) },
        ],
        sources: [{ title: source.title, filename: source.filename }],
      };
    },
    demo(input, ctx) { return JSON.stringify({ input, context: ctx.built, clinic: ctx.clinic }); },
    ...overrides,
  };
}

function response(provider, text = 'ok') {
  const bodies = {
    anthropic: { content: [{ type: 'text', text }], usage: {} },
    openai: { choices: [{ message: { content: text } }], usage: {} },
    gemini: { candidates: [{ content: { parts: [{ text }] } }], usageMetadata: {} },
  };
  return new Response(JSON.stringify(bodies[provider]));
}

function configure(provider) {
  ai.saveAiSettings({ ...ai.getAiSettings(), provider, monthlyBudgetKrw: 0, piiMode: 'mask' });
  require('../server/core/secrets').setSecret(`ai_key_${provider}`, 'fake-key-for-egress-only');
}

function assertNoRaw(serialized) {
  for (const raw of ['홍가람', '박다온', 'aB-00017', 'AB-00018']) assert.equal(serialized.includes(raw), false);
}

for (const provider of ['anthropic', 'openai', 'gemini']) {
  test(`${provider} serializes one coherent pseudonymized request across system history and metadata`, async () => {
    // Given
    configure(provider);
    ai.registerFeatures([feature()]);
    const bodies = [];
    const fetchImpl = async (_url, init) => {
      bodies.push(init.body);
      assertNoRaw(init.body);
      return response(provider);
    };
    // When
    const first = await ai.runFeature('board.egress', { text: source.text }, req, { fetchImpl });
    const second = await ai.runFeature('board.egress', { text: source.text }, req, { fetchImpl });
    // Then
    assert.equal(bodies.length, 2);
    assert.deepEqual(first.sources, [{ title: source.title, filename: source.filename }]);
    const a = [...bodies[0].matchAll(tokenRe)].map((m) => m[0]);
    const b = [...bodies[1].matchAll(tokenRe)].map((m) => m[0]);
    assert.equal(new Set(a).size, 4);
    assert.ok(a.length > 4);
    assert.ok(a.every((token) => !b.includes(token)));
    assert.ok([...new Set(a)].every((token) => a.filter((other) => other === token).length >= 3));
    assert.deepEqual(second.sources, first.sources);
    assert.equal(JSON.stringify(second.sources).includes('DXP:'), false);
    assert.equal(source.filename, '홍가람_aB-00017.txt');
  });
}

test('service checks role before parsing building settings or sending', async () => {
  // Given
  let touched = 0;
  ai.registerFeatures([feature({
    minRole: 'manager',
    input: { parse() { touched++; throw new Error('must not parse'); } },
    build() { touched++; },
  })]);
  // When / Then
  await assert.rejects(ai.runFeature('board.egress', {}, req, { fetchImpl() { touched++; } }), (e) => e.status === 403);
  assert.equal(touched, 0);
});

test('unsafe system source and history inputs block all actual fetch calls', async () => {
  // Given
  configure('openai');
  const cases = [
    '환자명: John Smith', '환자명: 김 민수', '김 민수 환자',
    '환자 John Smith', '환자명: 홍가람\n직원: 홍가람',
    '차트번호: A_0017', '차트번호: 00017\n금액 00017원',
    '[[DXP:injected:NAME:1]]', '900101-1234567', '4111 1111 1111 1111',
    '홍나래.txt',
  ];
  let calls = 0;
  for (const unsafe of cases) {
    ai.registerFeatures([feature({ build: () => ({ system: unsafe, messages: [{ role: 'user', content: 'safe' }] }) })]);
    // When / Then
    await assert.rejects(ai.runFeature('board.egress', {}, req, { fetchImpl() { calls++; } }), (e) => e.status === 422);
  }
  assert.equal(calls, 0);
});

test('demo receives the same sanitized input built context and clinic contacts', async () => {
  // Given
  ai.saveAiSettings({ ...ai.getAiSettings(), provider: 'demo', piiMode: 'mask' });
  const oldClinic = getSetting('clinic');
  setSetting('clinic', { ...oldClinic, phone: '02-555-0199', email: 'clinic@example.test' });
  let seen;
  ai.registerFeatures([feature({
    demo(input, ctx) {
      seen = { input, ctx };
      assertNoRaw(JSON.stringify(seen));
      return JSON.stringify({ input, built: ctx.built });
    },
  })]);
  try {
    // When
    const result = await ai.runFeature('board.egress', { text: source.text }, req);
    // Then
    assert.ok(result.text.includes('홍가람'));
    assert.ok(result.text.includes('aB-00017'));
    assert.equal(result.text.includes('DXP:'), false);
    assert.equal(seen.ctx.clinic.phone, '02-555-0199');
    assert.equal(seen.ctx.clinic.email, 'clinic@example.test');
    assert.ok(seen.ctx.built.system.includes(seen.input.text));
  } finally {
    setSetting('clinic', oldClinic);
  }
});

test('success failure and cancellation close captured request scopes without raw logs', async () => {
  // Given
  configure('openai');
  const create = pii.createRequestScope;
  const captured = [];
  pii.createRequestScope = (...args) => {
    const scope = create(...args);
    captured.push(scope);
    return scope;
  };
  const logs = [];
  const originalError = console.error;
  console.error = (...args) => logs.push(args);
  try {
    ai.registerFeatures([feature()]);
    // When
    await ai.runFeature('board.egress', { text: source.text }, req, { fetchImpl: async () => response('openai') });
    await assert.rejects(ai.runFeature('board.egress', { text: source.text }, req, {
      fetchImpl: async () => { throw new Error(source.text); },
    }), (e) => e.status === 502 && !e.message.includes('홍가람'));
    const controller = new AbortController();
    let entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const pending = ai.runFeature('board.egress', { text: source.text }, req, {
      signal: controller.signal,
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        entered();
      }),
    });
    await started;
    controller.abort();
    await assert.rejects(pending, (e) => e.status === 502 && e.extra.kind === 'cancelled');
    ai.saveAiSettings({ ...ai.getAiSettings(), provider: 'demo' });
    ai.registerFeatures([feature({ demo() { throw new Error(source.text); } })]);
    await assert.rejects(ai.runFeature('board.egress', { text: source.text }, req), (e) => e.status === 502);
    // Then
    assert.equal(captured.length, 4);
    for (const scope of captured) {
      assert.throws(() => scope.sanitize('safe'), pii.PrivacyError);
      assert.deepEqual(scope.info().findings, []);
    }
    assert.deepEqual(logs, []);
    const usage = JSON.stringify(all('SELECT * FROM ai_usage'));
    assertNoRaw(usage);
    assert.equal(usage.includes(req.user.name), false);
    assert.equal(usage.includes('DXP:'), false);
  } finally {
    pii.createRequestScope = create;
    console.error = originalError;
  }
});

test('provider serialization scans late model metadata and never exempts system contacts wholesale', async () => {
  // Given
  let calls = 0;
  const fetchImpl = async (_url, init) => { calls++; assert.equal(init.body.includes('010-8765-4321'), false); return response('openai'); };
  const opts = { apiKey: 'fake', model: 'm', system: '010-8765-4321', messages: [], maxTokens: 20, timeoutMs: 1000 };
  // When / Then
  await callProvider('openai', opts, fetchImpl);
  await assert.rejects(callProvider('openai', { ...opts, model: '900101-1234567' }, fetchImpl), pii.PrivacyError);
  assert.equal(calls, 1);
});

test('successful and blocked egress leave the stored minutes original unchanged', async () => {
  // Given
  configure('openai');
  const id = run("INSERT INTO documents(type,title,content,created_at,updated_at) VALUES('minutes',?,?,?,?)",
    source.title, source.text, '2026-10-18T00:00:00Z', '2026-10-18T00:00:00Z').lastInsertRowid;
  const original = get('SELECT * FROM documents WHERE id=?', id);
  ai.registerFeatures([feature({ build() { return { prompt: get('SELECT content FROM documents WHERE id=?', id).content }; } })]);
  // When
  await ai.runFeature('board.egress', {}, req, { fetchImpl: async (_url, init) => { assertNoRaw(init.body); return response('openai'); } });
  ai.registerFeatures([feature({ build() { return { prompt: original.content, system: '900101-1234567' }; } })]);
  await assert.rejects(ai.runFeature('board.egress', {}, req, { fetchImpl() { assert.fail('forbidden fetch'); } }), (e) => e.status === 422);
  // Then
  assert.deepEqual(get('SELECT * FROM documents WHERE id=?', id), original);
});

test('final serializer blocks unknown identifiers appended after preparation', async () => {
  for (const provider of ['anthropic', 'openai', 'gemini']) {
    for (const text of ['환자명: John Smith', '차트번호: A_0017', '환자명: 박다온', '900101-1234567',
      '4111 1111 1111 1111', '환자명: 홍가람수', '홍가람수', '환자명: 홍가람이', '차트번호: 4111-1234']) {
      // Given
      const scope = pii.createRequestScope();
      let calls = 0;
      try {
        const safe = scope.prepare({ system: '환자명: 홍가람\n차트번호: 4111', messages: [] });
        // When / Then
        await assert.rejects(callProvider(provider, {
          ...safe, model: 'm', apiKey: 'fake', maxTokens: 20, timeoutMs: 1000, privacy: scope,
          messages: [{ role: 'user', content: { metadata: text } }],
        }, async () => { calls++; return response(provider); }), pii.PrivacyError);
        assert.equal(calls, 0);
      } finally { scope.clear(); }
    }
  }
});

test('all providers block unsafe model transport fields with a service-owned scope', async () => {
  for (const provider of ['anthropic', 'openai', 'gemini']) {
    // Given
    const scope = pii.createRequestScope();
    let calls = 0;
    try {
      const safe = scope.prepare({ system: 'safe', messages: [] });
      // When / Then
      await assert.rejects(callProvider(provider, {
        ...safe, model: '900101-1234567', apiKey: 'fake', maxTokens: 20, timeoutMs: 1000, privacy: scope,
      }, async () => { calls++; return response(provider); }), pii.PrivacyError);
      assert.equal(calls, 0);
    } finally { scope.clear(); }
  }
});
