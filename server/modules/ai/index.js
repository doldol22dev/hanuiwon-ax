/*
 * 이 파일이 하는 일: 화면에서 AI 기능을 부르는 공통 API입니다.
 *
 *   GET  /api/ai/status   지금 AI 상태 (데모 모드인지, 이번 달 예산 사용률)
 *   POST /api/ai/run      { feature: '기능 이름', input: { ... } } → AI 결과
 *
 * 실제 처리(개인정보 필터, 예산, 공급자 호출, 비용 기록)는 server/ai/service.js 에서 합니다.
 */
const ai = require('../../ai/service');
const aiState = require('../../ai/state');
const { PROVIDERS } = require('../../ai/defaults');
const { HttpError } = require('../../core/errors');
const security = require('../../core/security');
const { assertFeatureAccess } = require('../../core/auth');

function register(r) {
  r.get('/status', (req, res) => {
    const s = ai.getAiSettings();
    const feature = req.query.feature ? ai.getFeature(String(req.query.feature)) : null;
    if (req.query.feature && !feature) throw new HttpError(404, '알 수 없는 AI 기능입니다.');
    if (feature) assertFeatureAccess(feature, req.user);
    const execution = aiState.executionView(s, feature ? s.models[s.provider]?.[ai.tierFor(feature, s)] || null : null);
    const b = ai.budgetStatus(s);
    res.json({
      provider: s.provider,
      providerLabel: PROVIDERS[s.provider]?.label,
      demo: execution.mode === 'demo',
      execution, capabilities: aiState.capabilities,
      connection: s.provider === 'demo' ? null : aiState.connectionView(s.provider, s),
      budget: { warn: b.warn, over: b.over, ratio: b.ratio, action: b.action, priced: b.priced, unpricedCalls: b.unpricedCalls,
        ...(req.user.level >= 2 ? { usedKrw: b.usedKrw, knownUsedKrw: b.knownUsedKrw, limitKrw: b.limitKrw } : {}) },
      piiMode: s.piiMode,
    });
  });

  r.post('/run', (req, res, next) => {
    const feature = String(req.body.feature || '');
    const definition = ai.getFeature(feature);
    if (definition) assertFeatureAccess(definition, req.user);
    // 한 사람이 1분에 30번 넘게 부르지 못하게 (실수로 반복 클릭, 비용 폭주 방지)
    if (!security.hit(`ai:${req.user.id}`, 30, 60000)) {
      return next(new HttpError(429, 'AI 요청이 너무 잦습니다. 1분 뒤에 다시 시도해 주세요.'));
    }
    const controller = new AbortController();
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', disconnect);
    res.once('close', disconnect);
    ai.runFeature(feature, req.body.input, req, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) res.json(result); })
      .catch((error) => { if (!controller.signal.aborted) next(error); })
      .finally(() => {
        req.off('aborted', disconnect);
        res.off('close', disconnect);
      });
  });

  r.post('/revalidate', (req, res, next) => {
    ai.revalidateResult(String(req.body.feature || ''), req.body.input, req.body.assertion, req)
      .then((result) => res.json(result))
      .catch(next);
  });
}

module.exports = { name: 'ai', migrations: [{
  id: 'ai_001_priced',
  up: 'ALTER TABLE ai_usage ADD COLUMN priced INTEGER NOT NULL DEFAULT 1 CHECK (priced IN (0, 1));',
}], register };
