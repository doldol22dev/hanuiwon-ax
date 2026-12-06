/* 이 파일이 하는 일: 비밀값 없이 키 보관·설정 버전·연결 시험·실행 상태를 구분합니다. */
const crypto = require('node:crypto');
const { get } = require('../core/db');
const { getSecret } = require('../core/secrets');
const { getSetting, setSetting } = require('../core/settings');
const cfg = require('../core/config');
const { providerAddress } = require('./address');

const capabilities = Object.freeze({
  text: true, voice: false, subscription: 'pending', retention: 'unknown',
  providerLimits: 'unknown', cancellation: true,
});

function keyView(provider) {
  const row = get('SELECT updated_at FROM secrets WHERE name = ?', `ai_key_${provider}`);
  if (!row) return { saved: false, readable: false, state: 'missing', updatedAt: null };
  const readable = getSecret(`ai_key_${provider}`) !== null;
  return { saved: true, readable, state: readable ? 'saved' : 'unreadable', updatedAt: row.updated_at };
}

function version(provider, settings) {
  // Only encrypted-key metadata participates: never hash a plaintext credential.
  const key = get('SELECT iv, tag FROM secrets WHERE name = ?', `ai_key_${provider}`) || null;
  const epoch = (getSetting('aiConnections') || {})[provider]?.epoch || null;
  return crypto.createHash('sha256').update(JSON.stringify({
    instance: cfg.config.instanceId, key, epoch, selected: settings.provider,
    models: settings.models[provider], address: provider === 'openai' ? settings.openaiBaseUrl : '',
    reasoning: settings.openaiReasoningEffort, allow: cfg.config.aiAllowedOpenaiBaseUrls,
  })).digest('hex');
}

function invalidate(provider) {
  const states = getSetting('aiConnections') || {};
  const providers = provider ? [provider] : ['openai', 'anthropic', 'gemini'];
  for (const p of providers) states[p] = { epoch: crypto.randomUUID() };
  setSetting('aiConnections', states);
}

function connectionView(provider, settings) {
  const key = keyView(provider);
  const configVersion = version(provider, settings);
  const saved = (getSetting('aiConnections') || {})[provider];
  const valid = key.state === 'saved' && saved?.configVersion === configVersion;
  let address = null;
  try { address = providerAddress(provider, provider === 'openai' ? settings.openaiBaseUrl : ''); } catch { /* Invalid legacy destination is not exposed. */ }
  return {
    selected: settings.provider === provider, keyState: key.state, configVersion, address,
    models: settings.models[provider], state: valid ? saved.state : 'unchecked',
    testedAt: valid ? saved.testedAt : null, testedModel: valid ? saved.testedModel : null,
    kind: valid ? saved.kind : null,
  };
}

function beginTest(provider, settings) {
  const states = getSetting('aiConnections') || {};
  const id = crypto.randomUUID();
  const configVersion = version(provider, settings);
  states[provider] = { epoch: states[provider]?.epoch, id, configVersion, state: 'unchecked', testedAt: null, testedModel: null, kind: null };
  setSetting('aiConnections', states);
  return { id, configVersion };
}

function finishTest(provider, settings, token, result) {
  const states = getSetting('aiConnections') || {};
  if (states[provider]?.id !== token.id || version(provider, settings) !== token.configVersion) return false;
  states[provider] = { ...states[provider], ...result };
  setSetting('aiConnections', states);
  return true;
}

function executionView(settings, model = null) {
  const provider = settings.provider;
  if (provider === 'demo') return { mode: 'demo', provider, model, address: null, demoReason: 'explicit_demo', keyState: 'missing' };
  const keyState = keyView(provider).state;
  let address;
  try { address = providerAddress(provider, provider === 'openai' ? settings.openaiBaseUrl : ''); }
  catch { return { mode: 'error', provider, model, address: null, demoReason: null, keyState, kind: 'address_policy' }; }
  return { mode: keyState === 'saved' ? 'api' : 'demo', provider, model, address,
    demoReason: keyState === 'missing' ? 'key_missing' : keyState === 'unreadable' ? 'key_unreadable' : null, keyState };
}

module.exports = { capabilities, keyView, version, invalidate, connectionView, beginTest, finishTest, executionView };
