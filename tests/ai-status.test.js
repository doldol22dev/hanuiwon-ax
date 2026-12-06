/* 이 파일이 하는 일: 실제 외부 접속 없이 P4 AI 상태·비용·주소·취소 경계를 검증합니다. */
const { test: nodeTest, before, after, beforeEach, afterEach } = require('node:test');
const test = (name, fn) => nodeTest(name, { timeout: 10000 }, fn);
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');
const ai = require('../server/ai/service');
const secrets = require('../server/core/secrets');
const db = require('../server/core/db');
const { defaultAiSettings } = require('../server/ai/defaults');
const cfg = require('../server/core/config');

let server;
const realFetch = globalThis.fetch;
let calls;
const ok = () => new Response(JSON.stringify({
  choices: [{ message: { content: '연결 완료' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 100, completion_tokens: 10 },
}), { status: 200 });
function intercept(handler = ok) {
  globalThis.fetch = (url, init) => {
    if (String(url).startsWith(server.base + '/')) return realFetch(url, init);
    calls.push({ url, init });
    return handler(url, init);
  };
}
async function save(patch = {}) {
  const response = await server.admin.put('/api/admin/ai', { ...ai.getAiSettings(), ...patch });
  assert.equal(response.status, 200);
  return response.data;
}
async function key() {
  return server.admin.put('/api/admin/ai/key', { provider: 'openai', key: 'fake-p4-credential-only' });
}
const input = { feature: 'board.polish', input: { kind: 'notice', text: '내일 회의 안내' } };
before(async () => { server = await startServer({ demo: true }); });
after(async () => { globalThis.fetch = realFetch; await server.close(); });
beforeEach(() => {
  calls = [];
  require('../server/core/security').resetRateLimits();
  ai.saveAiSettings(defaultAiSettings());
  for (const p of ['openai', 'anthropic', 'gemini']) secrets.deleteSecret(`ai_key_${p}`);
  db.run('DELETE FROM ai_usage');
  cfg.config.aiAllowedOpenaiBaseUrls = [];
  intercept();
});
afterEach(() => { globalThis.fetch = realFetch; });

test('key save and delete make no provider calls and expose separate state', async () => {
  const saved = await key();
  assert.equal(saved.status, 200);
  assert.equal(saved.data.keys.openai.state, 'saved');
  assert.equal(saved.data.connections.openai.state, 'unchecked');
  assert.equal(saved.data.connections.openai.selected, false);
  const deleted = await server.admin.del('/api/admin/ai/key/openai');
  assert.equal(deleted.data.keys.openai.state, 'missing');
  assert.equal(calls.length, 0);
});

test('missing key reason is visible before and after demo execution', async () => {
  await save({ provider: 'openai' });
  const status = await server.admin.get('/api/ai/status?feature=board.polish');
  assert.equal(status.data.execution.demoReason, 'key_missing');
  const result = await server.admin.post('/api/ai/run', input);
  assert.equal(result.status, 200);
  assert.equal(result.data.execution.demoReason, 'key_missing');
  assert.equal(calls.length, 0);
});

test('unknown price is null rather than zero', () => {
  const cost = ai.estimateCost(defaultAiSettings(), 'openai', 'unregistered', 100, 20);
  assert.deepEqual(cost, { usd: null, krw: null, priced: false });
});

test('unapproved address is rejected at save before any provider call', async () => {
  const response = await server.admin.put('/api/admin/ai', {
    ...ai.getAiSettings(), openaiBaseUrl: 'https://attacker.invalid/v1',
  });
  assert.equal(response.status, 400);
  assert.equal(response.data.error.kind, 'address_policy');
  assert.equal(calls.length, 0);
});

test('unreadable key is distinct from missing before and after demo', async () => {
  await key();
  db.run("UPDATE secrets SET ciphertext = 'broken' WHERE name = 'ai_key_openai'");
  await save({ provider: 'openai' });
  const view = (await server.admin.get('/api/admin/ai')).data;
  assert.equal(view.keys.openai.saved, true);
  assert.equal(view.keys.openai.state, 'unreadable');
  const status = (await server.admin.get('/api/ai/status')).data;
  assert.equal(status.execution.demoReason, 'key_unreadable');
  const result = await server.admin.post('/api/ai/run', input);
  assert.equal(result.status, 200);
  assert.equal(result.data.execution.demoReason, 'key_unreadable');
  const checked = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  assert.equal(checked.status, 400);
  assert.equal(checked.data.error.kind, 'key_unreadable');
  assert.equal(calls.length, 0);
});

test('explicit demo remains distinguishable from key fallback', async () => {
  const result = await server.admin.post('/api/ai/run', input);
  assert.equal(result.status, 200);
  assert.equal(result.data.execution.demoReason, 'explicit_demo');
  assert.equal(result.data.execution.mode, 'demo');
  assert.equal(calls.length, 0);
});

test('connection confirms only saved fast model and exposes honest capabilities', async () => {
  await key();
  await save({ provider: 'openai' });
  const result = await server.admin.post('/api/admin/ai/test', { provider: 'openai', model: 'unsaved-model', input: 'must-not-send-this' });
  assert.equal(result.status, 200);
  assert.equal(result.data.connection.state, 'confirmed');
  assert.equal(result.data.connection.testedModel, ai.getAiSettings().models.openai.fast);
  assert.ok(Number.isFinite(Date.parse(result.data.connection.testedAt)));
  assert.equal(result.data.reply, undefined);
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, ai.getAiSettings().models.openai.fast);
  assert.ok(!JSON.stringify(body).includes('must-not-send-this'));
  assert.equal(calls[0].init.redirect, 'error');
  const view = (await server.admin.get('/api/admin/ai')).data;
  assert.deepEqual(view.capabilities, { text: true, voice: false, subscription: 'pending',
    retention: 'unknown', providerLimits: 'unknown', cancellation: true });
  assert.equal(view.connections.openai.selected, true);
  assert.equal(view.connections.gemini.selected, false);
});

for (const costKrw of [100, 120]) {
  test(`connection test rejects exhausted budget at ${costKrw} without provider calls or usage writes`, async () => {
    await key();
    await save({ provider: 'openai', monthlyBudgetKrw: 100, budgetAction: 'block' });
    ai.logUsage({ feature: 'admin.test', provider: 'openai', status: 'ok', priced: false });
    ai.logUsage({ feature: 'admin.test', provider: 'openai', status: 'ok', costKrw });
    const beforeUsage = db.all('SELECT * FROM ai_usage ORDER BY id');
    const beforeConnection = (await server.admin.get('/api/admin/ai')).data.connections.openai;

    const response = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });

    assert.equal(calls.length, 0);
    assert.deepEqual(db.all('SELECT * FROM ai_usage ORDER BY id'), beforeUsage);
    assert.equal(response.status, 429);
    assert.equal(response.data.error.kind, 'budget');
    assert.equal(response.data.error.budget.usedKrw, null);
    assert.equal(response.data.error.budget.knownUsedKrw, costKrw);
    assert.equal(response.data.error.budget.limitKrw, 100);
    const afterConnection = (await server.admin.get('/api/admin/ai')).data.connections.openai;
    assert.deepEqual(afterConnection, beforeConnection);
  });
}

for (const [label, monthlyBudgetKrw, budgetAction] of [
  ['below budget', 200, 'block'],
  ['warning-only budget', 100, 'warn'],
  ['unlimited budget', 0, 'block'],
]) {
  test(`connection test preserves success and usage with ${label}`, async () => {
    await key();
    await save({ provider: 'openai', monthlyBudgetKrw, budgetAction });
    ai.logUsage({ feature: 'admin.test', provider: 'openai', status: 'ok', costKrw: 100 });
    const beforeCount = db.get('SELECT COUNT(*) AS n FROM ai_usage').n;

    const response = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });

    assert.equal(response.status, 200);
    assert.equal(response.data.ok, true);
    assert.equal(response.data.connection.state, 'confirmed');
    assert.equal(calls.length, 1);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM ai_usage').n, beforeCount + 1);
    const usage = db.get('SELECT * FROM ai_usage ORDER BY id DESC LIMIT 1');
    assert.equal(usage.feature, 'admin.test');
    assert.equal(usage.status, 'ok');
    assert.equal(usage.model, ai.getAiSettings().models.openai.fast);
    assert.equal(usage.input_tokens, 100);
    assert.equal(usage.output_tokens, 10);
    assert.ok(usage.cost_krw > 0);
  });
}

test('each connection test uses the same harmless payload without clinic context', async () => {
  await key();
  await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  const first = JSON.parse(calls[0].init.body);
  const clinic = (await server.admin.get('/api/admin/clinic')).data;
  assert.equal((await server.admin.put('/api/admin/clinic', { ...clinic, name: '허구 시험 병원' })).status, 200);
  await server.admin.post('/api/admin/ai/test', { provider: 'openai', text: 'different user content' });
  assert.deepEqual(JSON.parse(calls[1].init.body), first);
  assert.equal(first.messages.length, 2);
});

for (const change of ['key', 'delete', 'provider', 'address', 'fast', 'smart', 'reasoning']) {
  test(`${change} change invalidates confirmation including change away and back`, async () => {
    await key();
    await save({ provider: 'openai' });
    const before = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
    assert.equal(before.data.connection.state, 'confirmed');
    const settings = ai.getAiSettings();
    if (change === 'key') await key();
    if (change === 'delete') await server.admin.del('/api/admin/ai/key/openai');
    if (change === 'provider') { await save({ provider: 'gemini' }); await save({ provider: 'openai' }); }
    if (change === 'address') {
      cfg.config.aiAllowedOpenaiBaseUrls = ['https://proxy.invalid/v1'];
      await save({ openaiBaseUrl: 'https://proxy.invalid/v1' });
      await save({ openaiBaseUrl: '' });
    }
    if (change === 'fast' || change === 'smart') {
      await save({ models: { ...settings.models, openai: { ...settings.models.openai, [change]: 'different-model' } } });
      await save({ models: settings.models });
    }
    if (change === 'reasoning') { await save({ openaiReasoningEffort: 'high' }); await save({ openaiReasoningEffort: settings.openaiReasoningEffort }); }
    const after = (await server.admin.get('/api/admin/ai')).data.connections.openai;
    assert.equal(after.state, 'unchecked');
    assert.equal(after.testedAt, null);
    assert.notEqual(after.configVersion, before.data.connection.configVersion);
    assert.equal(calls.length, 1);
  });
}

test('unrelated budget edit preserves valid confirmation', async () => {
  await key();
  await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  const view = await save({ monthlyBudgetKrw: 500 });
  assert.equal(view.connections.openai.state, 'confirmed');
  assert.equal(calls.length, 1);
});

test('late successful test cannot confirm changed configuration', async () => {
  await key();
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  intercept(() => { entered.resolve(); return reply.promise; });
  const request = server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  await entered.promise;
  await key();
  reply.resolve(ok());
  const response = await request;
  assert.equal(response.status, 409);
  assert.equal(response.data.error.kind, 'stale_config');
  assert.equal(response.data.error.connection.state, 'unchecked');
});

test('older concurrent test cannot overwrite latest successful test', async () => {
  await key();
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  intercept(() => { if (calls.length === 1) { entered.resolve(); return reply.promise; } return ok(); });
  const older = server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  await entered.promise;
  const newer = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  reply.resolve(new Response('{"error":"bad"}', { status: 401 }));
  const response = await older;
  assert.equal(newer.status, 200);
  assert.equal(response.status, 409);
  assert.equal(response.data.error.connection.state, 'confirmed');
  assert.equal(response.data.error.connection.testedAt, newer.data.connection.testedAt);
});

test('cancelling a test rejects and cannot confirm even when fetch ignores abort', async () => {
  await key();
  const controller = new AbortController();
  const entered = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const request = ai.testConnection('openai', { user: { id: 1 } }, {
    signal: controller.signal,
    fetchImpl: () => { entered.resolve(); return reply.promise; },
  });
  const rejected = assert.rejects(request, (e) => e.extra.kind === 'cancelled' && e.extra.connection.state === 'failed');
  await entered.promise;
  controller.abort();
  await rejected;
  reply.resolve(ok());
  const view = (await server.admin.get('/api/admin/ai')).data.connections.openai;
  assert.equal(view.state, 'failed');
  assert.equal(view.kind, 'cancelled');
});

test('real provider failure remains an error with no demo result or secret dump', async () => {
  await key();
  await save({ provider: 'openai' });
  intercept(() => new Response('{"error":"fake-p4-credential-only"}', { status: 401 }));
  const response = await server.admin.post('/api/ai/run', input);
  assert.equal(response.status, 502);
  assert.equal(response.data.error.kind, 'auth');
  assert.equal(response.data.error.execution.mode, 'error');
  assert.equal(response.data.text, undefined);
  const checked = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  assert.equal(checked.data.error.connection.state, 'failed');
  assert.equal(checked.data.error.connection.kind, 'auth');
  const view = await server.admin.get('/api/admin/ai');
  const usage = await server.admin.get('/api/admin/usage');
  const audit = await server.admin.get('/api/admin/audit');
  for (const data of [response.data, checked.data, view.data, usage.data, audit.data]) {
    assert.equal(JSON.stringify(data).includes('fake-p4-credential-only'), false);
  }
});

test('unknown successful cost remains unpriced in every aggregate and budget', async () => {
  await key();
  const settings = ai.getAiSettings();
  await save({ provider: 'openai', prices: [], models: { ...settings.models, openai: { fast: 'unpriced-model', smart: 'unpriced-model' } } });
  const response = await server.admin.post('/api/ai/run', input);
  assert.equal(response.status, 200);
  assert.equal(response.data.execution.mode, 'api');
  assert.equal(response.data.usage.costKrw, null);
  assert.equal(response.data.usage.costUsd, null);
  assert.equal(response.data.usage.priced, false);
  await save({ prices: defaultAiSettings().prices, models: settings.models });
  await server.admin.post('/api/ai/run', input);
  const usage = (await server.admin.get('/api/admin/usage')).data;
  for (const item of [usage.total, ...usage.byFeature, ...usage.byUser, ...usage.byDay]) {
    assert.equal(item.costKrw, null);
    assert.equal(item.priced, false);
    assert.equal(item.unpricedCalls, 1);
    assert.ok(item.knownCostKrw > 0);
  }
  assert.equal(usage.total.costUsd, null);
  assert.equal(usage.budget.usedKrw, null);
  assert.equal(usage.budget.ratio, null);
  assert.ok(usage.budget.knownUsedKrw >= 0);
  assert.equal(usage.recent.find((row) => row.model === 'unpriced-model').costKrw, null);
  assert.equal(db.get("SELECT priced FROM ai_usage WHERE model = 'unpriced-model'").priced, 0);
  assert.equal(ai.getAiSettings().prices.length > 0, true);
});

test('address policy is enforced again for legacy saved settings and provider sends', async () => {
  await key();
  require('../server/core/settings').setSetting('ai', { ...ai.getAiSettings(), provider: 'openai', openaiBaseUrl: 'https://attacker.invalid/v1' });
  const status = await server.admin.get('/api/ai/status');
  assert.equal(status.data.execution.mode, 'error');
  const result = await server.admin.post('/api/ai/run', input);
  assert.equal(result.status, 400);
  assert.equal(result.data.error.kind, 'address_policy');
  await assert.rejects(require('../server/ai/providers').callProvider('openai', {
    apiKey: 'fake-only', baseUrl: 'https://attacker.invalid/v1',
  }, intercept), (e) => e.extra.kind === 'address_policy');
  assert.equal(calls.length, 0);
});

test('only exact installer allowlisted addresses are accepted with safe loopback HTTP', async () => {
  cfg.config.aiAllowedOpenaiBaseUrls = ['http://127.0.0.1:11434/v1', 'https://proxy.invalid/v1'];
  await key();
  await save({ provider: 'openai', openaiBaseUrl: 'http://127.0.0.1:11434/v1/' });
  const response = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  assert.equal(response.status, 200);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  for (const address of ['http://192.168.0.20:11434/v1', 'https://proxy.invalid/v2',
    'https://proxy.invalid.evil/v1', 'https://user:password@proxy.invalid/v1',
    'https://proxy.invalid/v1?key=fake', 'https://proxy.invalid/v1#fragment']) {
    const result = await server.admin.put('/api/admin/ai', { ...ai.getAiSettings(), openaiBaseUrl: address });
    assert.equal(result.status, 400);
  }
  assert.equal(calls.length, 1);
});

test('missing key connection test fails without making a provider call', async () => {
  const response = await server.admin.post('/api/admin/ai/test', { provider: 'openai' });
  assert.equal(response.status, 400);
  assert.equal(response.data.error.kind, 'key_missing');
  assert.equal(calls.length, 0);
});

test('HTTP connection-test disconnect cancels actual provider request and drops late success', async () => {
  await key();
  const entered = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const late = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const original = ai.testConnection;
  ai.testConnection = async (...args) => {
    try { return await original(...args); } finally { finished.resolve(); }
  };
  intercept((_url, init) => {
    init.signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    entered.resolve();
    return late.promise;
  });
  const controller = new AbortController();
  const request = realFetch(server.base + '/api/admin/ai/test', {
    method: 'POST', headers: { cookie: server.admin.cookie, 'x-csrf-token': server.admin.csrf,
      'content-type': 'application/json' }, body: JSON.stringify({ provider: 'openai' }), signal: controller.signal,
  });
  const rejected = assert.rejects(request, (e) => e.name === 'AbortError');
  try {
    await entered.promise;
    controller.abort();
    await rejected;
    await aborted.promise;
    await finished.promise;
    late.resolve(ok());
    const view = (await server.admin.get('/api/admin/ai')).data.connections.openai;
    assert.equal(view.state, 'failed');
    assert.equal(view.kind, 'cancelled');
  } finally {
    controller.abort();
    late.resolve(ok());
    ai.testConnection = original;
  }
});

test('known budget subtotal still blocks calls when other successful cost is unknown', async () => {
  await key();
  await save({ provider: 'openai', monthlyBudgetKrw: 100 });
  ai.logUsage({ feature: 'admin.test', provider: 'openai', status: 'ok', priced: false });
  ai.logUsage({ feature: 'admin.test', provider: 'openai', status: 'ok', costKrw: 120, costUsd: 0.1 });
  const response = await server.admin.post('/api/ai/run', input);
  assert.equal(response.status, 429);
  assert.equal(response.data.error.kind, 'budget');
  assert.equal(response.data.error.budget.usedKrw, null);
  assert.equal(response.data.error.budget.knownUsedKrw, 120);
  assert.equal(calls.length, 0);
});

test('in-flight actual run rejects results if key configuration changes', async () => {
  await key();
  await save({ provider: 'openai' });
  const entered = Promise.withResolvers();
  const late = Promise.withResolvers();
  intercept(() => { entered.resolve(); return late.promise; });
  const request = server.admin.post('/api/ai/run', input);
  await entered.promise;
  await key();
  late.resolve(ok());
  const response = await request;
  assert.equal(response.status, 409);
  assert.equal(response.data.error.kind, 'stale_config');
  assert.equal(response.data.error.execution.mode, 'error');
  assert.equal(response.data.assertion, undefined);
});
