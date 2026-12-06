/*
 * 이 파일이 하는 일: 모든 AI 기능이 거치는 "한 개의 관문"입니다.
 *
 * AI 요청 하나가 처리되는 순서
 *   1) 입력 검사      — 기능별로 정해 둔 칸(목적, 내용 등)이 올바른지 확인
 *   2) 질문지 만들기   — 기능별 build()가 AI에게 보낼 지시문(system)과 본문(prompt)을 만듦
 *   3) 개인정보 필터   — 본문에서 주민번호·전화번호 등을 찾아 가리거나 차단 (pii.js)
 *   4) 공급자 결정     — 데모 모드이거나 키가 없으면 예시 응답, 아니면 실제 AI
 *   5) 예산 확인       — 이번 달 사용액이 월 예산을 넘었으면 차단(또는 경고)
 *   6) 호출·기록       — 사용 토큰과 예상 비용을 ai_usage 표에 기록 (글 내용은 저장하지 않음)
 *
 * 기능(feature) 정의 모양 — 각 모듈의 ai.js 에 있습니다.
 *   { key, label, group, tier:'fast'|'smart', maxTokens, input: v.object(...),
 *     build(input, ctx) → { system, prompt, messages?, sources? },
 *     demo(input, ctx) → '예시 응답 글', parse?(text) → 구조화 데이터 }
 */
const { get, run, all } = require('../core/db');
const { getSetting, setSetting } = require('../core/settings');
const { getSecret } = require('../core/secrets');
const { HttpError } = require('../core/errors');
const { defaultAiSettings, PROVIDERS } = require('./defaults');
const pii = require('./pii');
const { callProvider, AiError } = require('./providers');
const time = require('../core/time');
const profile = require('../core/profile');
const auth = require('../core/auth');
const crypto = require('node:crypto');
const cfg = require('../core/config');
const state = require('./state');
const { providerAddress } = require('./address');

const features = new Map();
// 검증표에는 원문/대응표를 넣지 않습니다. 재시작하면 이전 검증표도 무효입니다.
const assertionKey = crypto.randomBytes(32);
const digest = (value) => crypto.createHmac('sha256', assertionKey).update(JSON.stringify(value)).digest('hex');
const stale = () => new HttpError(409, '로그인 상태나 원문이 바뀌었습니다. 현재 내용을 확인하고 AI를 다시 실행해 주세요.', { kind: 'stale' });

/** req.user는 요청 시작 때의 사본이므로 복원/적용 판단에 재사용하지 않습니다. */
function currentIdentity(req, feature) {
  const token = auth.parseCookies(req.headers?.cookie)[auth.cookieName()];
  const session = token && get('SELECT * FROM sessions WHERE id = ?', auth.sha256(token));
  const security = getSetting('security');
  const now = Date.now();
  if (!session || !Number.isFinite(Date.parse(session.created_at)) || !Number.isFinite(Date.parse(session.last_seen_at)) ||
      now - Date.parse(session.last_seen_at) >= (security.idleMinutes || 480) * 60000 ||
      now - Date.parse(session.created_at) >= (security.absoluteHours || 16) * 3600000) {
    throw new HttpError(401, '로그인이 만료되었습니다. 다시 로그인해 주세요.', { kind: 'stale' });
  }
  const row = get("SELECT * FROM users WHERE id = ? AND status = 'active'", session.user_id);
  if (!row?.password_hash || row.must_change_password) throw new HttpError(403, '현재 계정으로 AI 결과를 사용할 수 없습니다.', { kind: 'stale' });
  const user = { ...auth.publicUser(row), level: auth.ROLE_LEVEL[row.role] || 0 };
  auth.assertFeatureAccess(feature, user);
  if (getFeature(feature.key) !== feature) throw stale();
  const binding = digest({
    instance: cfg.config.instanceId, session: session.id, created: session.created_at, csrf: session.csrf_token,
    user: row, profile: profile.profileView(), security,
  });
  return { user, binding };
}

async function readSnapshot(feature, input, identity) {
  const clinic = clinicContext();
  const ctx = { clinic, user: identity.user, today: feature.key === 'docs.minutes' ? time.seoulToday() : time.today(), baseSystem: baseSystem(clinic) };
  let built;
  try {
    built = await feature.build(input, ctx);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'AI 요청을 준비하지 못했습니다.', { kind: 'unknown' });
  }
  return { ctx, built, version: digest({ input, ctx, built }) };
}

async function assertSnapshot(feature, input, req, original, signal) {
  if (signal?.aborted) throw new AiError('cancelled', 'AI 요청을 취소했습니다.');
  const identity = currentIdentity(req, feature);
  if (identity.binding !== original.binding || Date.now() >= original.expires) throw stale();
  const latest = await readSnapshot(feature, input, identity);
  if (latest.version !== original.snapshot || currentIdentity(req, feature).binding !== original.binding) throw stale();
  if (signal?.aborted) throw new AiError('cancelled', 'AI 요청을 취소했습니다.');
}

/** 결과 적용 전 읽기 전용 확인. 원문 입력은 브라우저가 재전달하고 서명된 지문과 대조합니다. */
async function revalidateResult(featureKey, rawInput, assertion, req) {
  if (typeof assertion !== 'string' || assertion.length > 2048) throw stale();
  const [body, signature, extra] = assertion.split('.');
  if (!body || !signature || extra || digest(body) !== signature) throw stale();
  let original;
  try { original = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw stale(); }
  const feature = getFeature(featureKey);
  if (!feature || original.feature !== featureKey) throw stale();
  currentIdentity(req, feature);
  const input = feature.input ? feature.input.parse(rawInput || {}) : rawInput || {};
  await assertSnapshot(feature, input, req, original);
  return { ok: true };
}

/** JSON 기능의 실제 출력 계약. 느슨한 parse()의 빈 기본값을 성공으로 세지 않습니다. */
function validateOutput(feature, text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Invalid output');
  const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const str = (x) => typeof x === 'string';
  const list = (x, check, max) => Array.isArray(x) && x.length <= max && x.every(check);
  const schemas = {
    'docs.minutes': (d) => require('../modules/documents/due').validateMinutesWire(d),
    'checklists.suggest': (d) => list(d, (x) => object(x) && str(x.text) && !!x.text.trim() && str(x.hint), 20),
    'hr.onboarding': (d) => list(d, (x) => object(x) && str(x.title) && !!x.title.trim() && ['첫날', '첫 주', '첫 달'].includes(x.phase), 20),
    'inventory.parseInvoice': (d) => list(d, (x) => object(x) && str(x.name) && !!x.name.trim() &&
      (x.spec === null || str(x.spec)) && Number.isFinite(x.qty) && x.qty > 0 &&
      (x.unitPrice === null || (Number.isFinite(x.unitPrice) && x.unitPrice >= 0)), 100),
    'expenses.categorize': (d) => list(d, (x) => object(x) && Number.isInteger(x.index) && x.index >= 0 && str(x.category) && !!x.category.trim(), 100),
    'comms.review': (d) => object(d) && list(d.replies, (x) => object(x) && str(x.label) && str(x.text) && !!x.text.trim(), 3) && d.replies.length > 0,
  };
  const schema = schemas[feature.key];
  const data = schema ? extractJson(text) : undefined;
  if (schema && !schema(data)) throw new Error('Invalid output schema');
  return data;
}

function registerFeatures(list) {
  features.clear();
  for (const f of list || []) features.set(f.key, f);
}
function getFeature(key) {
  const feature = features.get(key);
  if (!feature) return undefined;
  const capability = feature.capability || feature.key.split('.')[0];
  return profile.isEnabled(capability) ? feature : undefined;
}
function listFeatures() {
  return [...features.values()].filter((f) => getFeature(f.key));
}

// ---------- 설정 ----------
function getAiSettings() {
  const def = defaultAiSettings();
  const saved = getSetting('ai') || {};
  const s = { ...def, ...saved };
  s.models = { ...def.models };
  for (const p of Object.keys(def.models)) s.models[p] = { ...def.models[p], ...((saved.models || {})[p] || {}) };
  s.featureTiers = { ...(saved.featureTiers || {}) };
  if (!Array.isArray(s.prices)) s.prices = def.prices;
  return s;
}

function saveAiSettings(next) {
  providerAddress('openai', next.openaiBaseUrl || '');
  const previous = getAiSettings();
  if (previous.provider !== next.provider || previous.openaiBaseUrl !== next.openaiBaseUrl ||
      previous.openaiReasoningEffort !== next.openaiReasoningEffort ||
      JSON.stringify(previous.models) !== JSON.stringify(next.models)) state.invalidate();
  setSetting('ai', next);
}

function tierFor(feature, settings) {
  return settings.featureTiers[feature.key] || feature.tier || 'fast';
}

function priceFor(settings, provider, model) {
  return settings.prices.find((p) => p.provider === provider && p.model === model) || null;
}

/** 토큰 수 → 예상 비용 (USD, 원) */
function estimateCost(settings, provider, model, inputTokens, outputTokens, cachedTokens = 0) {
  const p = priceFor(settings, provider, model);
  if (!p) return { usd: null, krw: null, priced: false };
  const usd = (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output + (cachedTokens / 1e6) * (p.cached ?? p.input);
  return { usd, krw: usd * (Number(settings.exchangeRate) || 0), priced: true };
}

// ---------- 예산 ----------
function monthStartIso() {
  const [y, m] = time.thisMonth().split('-').map(Number);
  return new Date(y, m - 1, 1).toISOString();
}

function monthSpendKrw() {
  const r = get("SELECT COALESCE(SUM(cost_krw), 0) AS krw FROM ai_usage WHERE at >= ? AND status = 'ok'", monthStartIso());
  return r.krw;
}

function budgetStatus(settings = getAiSettings()) {
  const used = monthSpendKrw();
  const unpricedCalls = get("SELECT COUNT(*) AS n FROM ai_usage WHERE at >= ? AND status = 'ok' AND priced = 0", monthStartIso()).n;
  const limit = Number(settings.monthlyBudgetKrw) || 0;
  const ratio = limit > 0 ? used / limit : 0;
  return {
    usedKrw: unpricedCalls ? null : Math.round(used),
    knownUsedKrw: Math.round(used),
    unpricedCalls,
    priced: unpricedCalls === 0,
    limitKrw: limit,
    ratio: unpricedCalls ? null : ratio,
    warn: limit > 0 && ratio >= (settings.warnRatio || 0.8),
    over: limit > 0 && used >= limit,
    action: settings.budgetAction,
  };
}

// ---------- 사용량 기록 ----------
function logUsage(row) {
  run(
    `INSERT INTO ai_usage (at, user_id, user_name, feature, provider, model, input_tokens, output_tokens, cached_tokens,
       cost_usd, cost_krw, status, pii_types, duration_ms, error, priced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    new Date().toISOString(),
    row.userId ?? null,
    row.userName ?? null,
    row.feature,
    row.provider,
    row.model ?? null,
    row.inputTokens || 0,
    row.outputTokens || 0,
    row.cachedTokens || 0,
    row.costUsd || 0,
    row.costKrw || 0,
    row.status,
    row.piiTypes || null,
    row.durationMs ?? null,
    row.error ? String(row.error).slice(0, 300) : null,
    row.priced === false ? 0 : 1
  );
}

/** 대략적인 토큰 수 추정 (데모 모드 기록용). 한국어는 글자당 약 1토큰으로 넉넉히 계산 */
function roughTokens(s) {
  return Math.ceil(String(s || '').length * 1.0);
}

// ---------- 공통 지시문 ----------
function clinicContext() {
  const c = getSetting('clinic');
  return c;
}

/** 모든 AI 기능 앞에 붙는 공통 원칙 */
function baseSystem(clinic) {
  const hanuiwon = profile.getProfile().industry === 'hanuiwon';
  const name = clinic?.name ? `"${clinic.name}"` : hanuiwon ? '한 한의원' : '한 치과의원';
  return [
    `당신은 ${name}의 원내 업무를 돕는 AI 비서입니다. 사용자는 ${hanuiwon ? '한의사, 실장, 간호조무사 등 한의원 직원' : '원장, 실장, 치과위생사, 간호조무사 등 치과 직원'}입니다.`,
    '원칙:',
    `- 한국어로, 정중하고 자연스럽게, ${hanuiwon ? '한의원' : '치과'}에서 바로 쓸 수 있는 문장으로 씁니다.`,
    '- 환자 개인정보(이름, 연락처, 주민번호, 차트번호, 진료 내용)를 만들어 내거나 추측하지 않습니다. 필요한 자리는 {이름}처럼 빈칸으로 둡니다.',
    '- [이름], [전화번호]처럼 대괄호로 가려진 부분은 개인정보 보호를 위해 가린 것이니 그대로 두거나 빈칸으로 처리합니다.',
    '- 의료법상 의료광고 규정을 지킵니다: 치료 효과를 보장하거나 단정하지 않고, "최고/최초/유일/100%" 같은 과장 표현, 다른 병원과의 비교, 치료 경험담 유도를 쓰지 않습니다.',
    '- 모르는 사실(가격, 법령 세부 조항 등)은 지어내지 말고 "확인 필요"라고 표시합니다.',
    '- 법률·노무·세무 자문을 대신하지 않습니다. 필요하면 전문가 확인을 권합니다.',
    '- 마크다운은 제목(#), 목록(-), 굵게(**) 정도만 간단히 씁니다.',
  ].join('\n');
}

// ---------- 실행 ----------
/**
 * AI 기능 하나를 실행합니다.
 * @param {string} featureKey  예) 'docs.write'
 * @param {object} rawInput    화면에서 보낸 입력
 * @param {object} req         Express 요청 (사용자 정보)
 * @param {{fetchImpl?: Function}} [opts]
 */
async function runFeature(featureKey, rawInput, req, opts = {}) {
  const feature = getFeature(featureKey);
  if (!feature) throw new HttpError(404, '알 수 없는 AI 기능입니다.');
  auth.assertFeatureAccess(feature, req.user);
  const identity = currentIdentity(req, feature);
  const input = feature.input ? feature.input.parse(rawInput || {}) : rawInput || {};
  const settings = getAiSettings();
  const selectedModel = settings.models[settings.provider]?.[tierFor(feature, settings)] || null;
  const execution = state.executionView(settings, selectedModel);
  const configVersion = state.version(settings.provider, settings);
  const assertConfiguration = () => {
    if (state.version(settings.provider, getAiSettings()) !== configVersion) {
      throw new HttpError(409, 'AI 설정이 바뀌었습니다. 현재 설정으로 다시 실행해 주세요.', { kind: 'stale_config' });
    }
  };
  const { ctx, built, version } = await readSnapshot(feature, input, identity);
  const clinic = ctx.clinic;
  const original = { feature: featureKey, request: crypto.randomBytes(16).toString('base64url'), binding: identity.binding, snapshot: version, expires: Date.now() + 10 * 60000 };
  // 3) 지시문·문맥·이전 답변·출처를 하나의 요청별 대응표로 처리합니다.
  const allow = [clinic.phone, clinic.email].filter(Boolean);
  const privacy = pii.createRequestScope({ allow, mode: settings.piiMode, staffNames: [identity.user.name].filter(Boolean) });
  const userInfo = { userId: identity.user.id };
  let provider = settings.provider;
  let model;
  let piiTypes = null;
  const started = Date.now();
  try {
    await assertSnapshot(feature, input, req, original, opts.signal);
    // 서버 내부 지문은 외부 문맥이 아닙니다. 임의 숫자열이 개인정보로 오인되지 않게 제외합니다.
    const outbound = { ...built };
    delete outbound.sourceVersion;
    delete outbound.corpusVersion;
    const safe = privacy.prepare({ input, ctx, built: outbound });
    const complete = async (result) => {
      await assertSnapshot(feature, input, req, original, opts.signal);
      assertConfiguration();
      const restored = privacy.restoreValidated(result, (whole) => {
        const data = validateOutput(feature, whole.text);
        return { ...whole, ...(data === undefined ? {} : { data }) };
      });
      if (featureKey === 'docs.minutes') {
        try {
          restored.data = require('../modules/documents/due').normalizeMinutesOutput(restored.data, input, ctx);
        } catch {
          throw new HttpError(422, '회의 기한을 원문에서 확인하지 못했습니다. 담당자와 기한을 확인하고 다시 실행해 주세요.', { kind: 'invalid_output' });
        }
      }
      if (featureKey === 'assistant.ask') {
        const descriptors = built.sourceVersion.descriptors;
        restored.sources = (restored.sources || []).map((source) => {
          const descriptor = descriptors.find((d) => d.n === source.n);
          return { n: source.n, title: source.title, heading: source.heading, snippet: source.snippet, score: source.score, ...descriptor };
        });
      }
      // 구조화 JSON은 검증된 문자열 값을 그대로 보존합니다. 텍스트용 parse는 복원 후 실행합니다.
      if (restored.data !== undefined) {
        if (featureKey === 'checklists.suggest' || featureKey === 'hr.onboarding') restored.data = { items: restored.data };
        if (featureKey === 'inventory.parseInvoice') restored.data = { lines: restored.data };
        if (featureKey === 'comms.review') restored.data = feature.parse(restored.text);
      } else if (feature.parse) {
        restored.data = feature.parse(restored.text);
      }
      const body = Buffer.from(JSON.stringify(original)).toString('base64url');
      return { ...restored, assertion: `${body}.${digest(body)}` };
    };
    const system = safe.built.system || safe.ctx.baseSystem;
    const safeMessages = safe.built.messages || [{ role: 'user', content: safe.built.prompt || '' }];
    const piiInfo = privacy.info();
    piiTypes = piiInfo.findings.map((f) => f.type).join(',') || null;

    // 4) 공급자 결정
    assertConfiguration();
    const tier = tierFor(feature, settings);
    let notice = '';
    if (execution.mode === 'error') throw new HttpError(400, '허용되지 않은 AI 주소입니다.', { kind: 'address_policy' });
    const apiKey = provider !== 'demo' ? getSecret(`ai_key_${provider}`) : null;
    const reasons = {
      explicit_demo: '데모 모드를 선택해 예시로 응답했습니다.',
      key_missing: `${PROVIDERS[provider]?.label || provider} API 키가 없어서 데모로 응답했습니다. 관리 → AI 설정에서 키를 저장해 주세요.`,
      key_unreadable: '저장된 API 키를 읽을 수 없어 데모로 응답했습니다. 관리 → AI 설정에서 키를 복구하거나 다시 저장해 주세요.',
    };
    if (execution.mode === 'demo') { notice = reasons[execution.demoReason]; provider = 'demo'; }
    if (provider === 'demo') {
      const text = privacy.sanitize(await feature.demo(safe.input, { ...safe.ctx, built: safe.built }));
      const result = await complete({ text, demo: true, execution, notice, pii: piiInfo, tier, provider: 'demo', model: 'demo', sources: safe.built.sources });
      logUsage({
        ...userInfo,
        feature: featureKey,
        provider: 'demo',
        model: 'demo',
        inputTokens: roughTokens(system) + safeMessages.reduce((n, m) => n + roughTokens(m.content), 0),
        outputTokens: roughTokens(text),
        status: 'demo',
        piiTypes,
        durationMs: Date.now() - started,
      });
      return result;
    }

    // 5) 예산 확인
    const budget = budgetStatus(settings);
    if (budget.over && settings.budgetAction === 'block') {
      logUsage({ ...userInfo, feature: featureKey, provider, status: 'blocked_budget', piiTypes });
      throw new HttpError(
        429,
        `이번 달 AI 예산(${budget.limitKrw.toLocaleString('ko-KR')}원)을 모두 사용해 AI 기능을 잠시 멈췄습니다. 원장님이 관리 → AI 설정에서 예산을 늘릴 수 있습니다.`,
        { kind: 'budget', budget }
      );
    }

    // 6) 실제 호출
    model = settings.models[provider]?.[tier];
    const timeoutMs = (feature.timeoutSec || settings.timeoutSec || 60) * 1000;
    const r = await callProvider(
      provider,
      {
        apiKey,
        model,
        system,
        messages: safeMessages,
        maxTokens: feature.maxTokens || 1500,
        timeoutMs,
        baseUrl: provider === 'openai' ? settings.openaiBaseUrl || '' : '',
        reasoningEffort: provider === 'openai' ? settings.openaiReasoningEffort : undefined,
        privacy,
        signal: opts.signal,
      },
      opts.fetchImpl
    );
    const result = await complete({ text: r.text, sources: safe.built.sources });
    const cost = estimateCost(settings, provider, model, r.inputTokens, r.outputTokens, r.cachedTokens);
    logUsage({
      ...userInfo,
      feature: featureKey,
      provider,
      model,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      cachedTokens: r.cachedTokens,
      costUsd: cost.usd,
      costKrw: cost.krw,
      priced: cost.priced,
      status: 'ok',
      piiTypes,
      durationMs: Date.now() - started,
    });
    const after = budgetStatus(settings);
    if (r.truncated) notice = (notice ? notice + ' ' : '') + '답이 길어 중간에 잘렸을 수 있습니다.';
    if (!after.priced) notice += ' 가격 미등록 사용이 있어 총 비용과 예산 사용률은 미산정입니다.';
    if (after.over) notice += ` 이번 달 산정된 AI 비용이 예산을 넘었습니다(${after.knownUsedKrw.toLocaleString('ko-KR')}원 / ${after.limitKrw.toLocaleString('ko-KR')}원).`;
    else if (after.warn && after.priced) notice += ` 이번 달 AI 예산의 ${Math.round(after.ratio * 100)}%를 사용했습니다.`;
    return {
      ...result,
      demo: false,
      execution,
      notice,
      pii: piiInfo,
      tier,
      provider,
      model,
      usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens, cachedTokens: r.cachedTokens,
        costKrw: cost.priced ? Math.round(cost.krw * 100) / 100 : null, costUsd: cost.usd, priced: cost.priced },
    };
  } catch (e) {
    if (e instanceof pii.PrivacyError) {
      logUsage({ ...userInfo, feature: featureKey, provider, status: 'blocked_pii' });
      throw new HttpError(422, e.message, { kind: 'pii', execution: { ...execution, mode: 'error' } });
    }
    if (e instanceof HttpError) {
      e.extra = { ...e.extra, execution: { ...execution, mode: 'error' } };
      throw e;
    }
    logUsage({
      ...userInfo,
      feature: featureKey,
      provider,
      model,
      status: 'error',
      piiTypes,
      durationMs: Date.now() - started,
      error: e instanceof AiError ? `${e.kind}:${e.status || ''}` : 'unknown',
    });
    throw new HttpError(502, e instanceof AiError ? e.message : 'AI 처리 중 문제가 생겼습니다.', {
      kind: e instanceof AiError ? e.kind : 'unknown', execution: { ...execution, mode: 'error' },
    });
  } finally {
    privacy.clear();
  }
}

/** AI 설정 화면의 "연결 테스트" 버튼 */
async function testConnection(provider, req, opts = {}) {
  const settings = getAiSettings();
  const keyState = state.keyView(provider).state;
  if (keyState !== 'saved') throw new HttpError(400,
    keyState === 'unreadable' ? '저장된 API 키를 읽을 수 없습니다. 키를 다시 저장해 주세요.' : '먼저 API 키를 저장해 주세요.',
    { kind: keyState === 'unreadable' ? 'key_unreadable' : 'key_missing', connection: state.connectionView(provider, settings) });
  const budget = budgetStatus(settings);
  if (budget.over && settings.budgetAction === 'block') {
    throw new HttpError(
      429,
      `이번 달 AI 예산(${budget.limitKrw.toLocaleString('ko-KR')}원)을 모두 사용해 AI 기능을 잠시 멈췄습니다. 원장님이 관리 → AI 설정에서 예산을 늘릴 수 있습니다.`,
      { kind: 'budget', budget, connection: state.connectionView(provider, settings) }
    );
  }
  const apiKey = getSecret(`ai_key_${provider}`);
  const model = settings.models[provider]?.fast;
  const started = Date.now();
  const token = state.beginTest(provider, settings);
  try {
    const r = await callProvider(
      provider,
      {
        apiKey,
        model,
        system: '연결 테스트입니다.',
        messages: [{ role: 'user', content: '"연결 성공"이라고만 답하세요.' }],
        maxTokens: 50,
        timeoutMs: 30000,
        baseUrl: provider === 'openai' ? settings.openaiBaseUrl || '' : '',
        reasoningEffort: provider === 'openai' ? settings.openaiReasoningEffort : undefined,
        signal: opts.signal,
      },
      opts.fetchImpl
    );
    const cost = estimateCost(settings, provider, model, r.inputTokens, r.outputTokens, r.cachedTokens);
    logUsage({
      userId: req.user?.id,
      feature: 'admin.test',
      provider,
      model,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      costUsd: cost.usd,
      costKrw: cost.krw,
      priced: cost.priced,
      status: 'ok',
      durationMs: Date.now() - started,
    });
    if (!state.finishTest(provider, getAiSettings(), token, {
      state: 'confirmed', testedAt: new Date().toISOString(), testedModel: model, kind: null,
    })) throw new HttpError(409, '저장된 AI 설정이 바뀌었거나 새 시험이 시작되었습니다. 현재 설정으로 다시 확인해 주세요.', { kind: 'stale_config' });
    return { ok: true, model, durationMs: Date.now() - started, connection: state.connectionView(provider, getAiSettings()) };
  } catch (e) {
    if (e instanceof HttpError && e.extra?.kind === 'stale_config') {
      e.extra.connection = state.connectionView(provider, getAiSettings());
      throw e;
    }
    const kind = e instanceof AiError ? e.kind : e instanceof HttpError ? e.extra?.kind : 'unknown';
    const current = state.finishTest(provider, getAiSettings(), token, {
      state: 'failed', testedAt: new Date().toISOString(), testedModel: model, kind,
    });
    logUsage({ userId: req.user?.id, feature: 'admin.test', provider, model, status: 'error', error: e instanceof AiError ? e.kind : 'unknown' });
    if (!current) throw new HttpError(409, 'AI 설정이나 연결 시험이 바뀌었습니다. 현재 설정으로 다시 확인해 주세요.',
      { kind: 'stale_config', connection: state.connectionView(provider, getAiSettings()) });
    throw new HttpError(e instanceof HttpError ? e.status : 502,
      e instanceof AiError || e instanceof HttpError ? e.message : '연결 테스트 중 문제가 생겼습니다.',
      { kind, connection: state.connectionView(provider, getAiSettings()) });
  }
}

/** 완전한 JSON 또는 단일 완전한 코드 블록을 읽으며 잘린 JSON을 추측하지 않습니다. */
function extractJson(text) {
  const s = String(text || '').trim();
  const blocks = [...s.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)];
  if (blocks.length > 1) throw new SyntaxError('Multiple JSON blocks');
  return JSON.parse(blocks.length ? blocks[0][1] : s);
}

/** 사용량 통계 (관리 화면용) */
function usageSummary(month) {
  const ym = month || time.thisMonth();
  const [y, m] = ym.split('-').map(Number);
  const from = new Date(y, m - 1, 1).toISOString();
  const to = new Date(y, m, 1).toISOString();
  const rows = all('SELECT * FROM ai_usage WHERE at >= ? AND at < ? ORDER BY at DESC', from, to);
  const total = { calls: 0, ok: 0, errors: 0, blockedPii: 0, blockedBudget: 0, demo: 0, inputTokens: 0, outputTokens: 0, costKrw: 0, costUsd: 0 };
  const byFeature = {};
  const byUser = {};
  const byDay = {};
  for (const r of rows) {
    total.calls++;
    if (r.status === 'ok') total.ok++;
    else if (r.status === 'error') total.errors++;
    else if (r.status === 'blocked_pii') total.blockedPii++;
    else if (r.status === 'blocked_budget') total.blockedBudget++;
    else if (r.status === 'demo') total.demo++;
    total.inputTokens += r.input_tokens;
    total.outputTokens += r.output_tokens;
    total.costKrw += r.cost_krw;
    total.costUsd += r.cost_usd;
    const f = (byFeature[r.feature] ||= { feature: r.feature, label: getFeature(r.feature)?.label || r.feature, calls: 0, costKrw: 0, tokens: 0 });
    f.calls++;
    f.costKrw += r.cost_krw;
    f.tokens += r.input_tokens + r.output_tokens;
    const uName = r.user_name || '알 수 없음';
    const u = (byUser[uName] ||= { user: uName, calls: 0, costKrw: 0 });
    u.calls++;
    u.costKrw += r.cost_krw;
    const day = time.toDateStr(new Date(r.at));
    const d = (byDay[day] ||= { day, calls: 0, costKrw: 0 });
    d.calls++;
    d.costKrw += r.cost_krw;
  }
  const costViews = [total, ...Object.values(byFeature), ...Object.values(byUser), ...Object.values(byDay)];
  for (const item of costViews) {
    item.knownCostKrw = item.costKrw;
    item.unpricedCalls = rows.filter((r) => r.status === 'ok' && !r.priced &&
      (item === total || (item.feature !== undefined ? r.feature === item.feature :
        item.user !== undefined ? (r.user_name || '알 수 없음') === item.user : time.toDateStr(new Date(r.at)) === item.day))).length;
    item.priced = item.unpricedCalls === 0;
    if (!item.priced) item.costKrw = null;
  }
  total.knownCostUsd = total.costUsd;
  if (!total.priced) total.costUsd = null;
  const recent = rows.slice(0, 50).map((r) => ({
    at: r.at,
    user: r.user_name,
    feature: getFeature(r.feature)?.label || r.feature,
    provider: r.provider,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costKrw: r.priced ? r.cost_krw : null,
    priced: !!r.priced,
    status: r.status,
    piiTypes: r.pii_types,
    durationMs: r.duration_ms,
    error: r.error,
  }));
  return {
    month: ym,
    total,
    byFeature: Object.values(byFeature).sort((a, b) => b.calls - a.calls),
    byUser: Object.values(byUser).sort((a, b) => b.calls - a.calls),
    byDay: Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day)),
    recent,
    budget: budgetStatus(),
  };
}

module.exports = {
  registerFeatures,
  getFeature,
  listFeatures,
  getAiSettings,
  saveAiSettings,
  estimateCost,
  budgetStatus,
  monthSpendKrw,
  runFeature,
  revalidateResult,
  testConnection,
  extractJson,
  usageSummary,
  baseSystem,
  tierFor,
  logUsage,
};
