/*
 * 이 파일이 하는 일: AI 기능 화면에서 공통으로 쓰는 부품입니다.
 *
 *   PiiBanner  : "환자 개인정보 입력 금지" 안내 (AI 입력칸 바로 위에 꼭 둡니다)
 *   useAI      : AI 기능 실행 도우미 → const ai = useAI('docs.write'); await ai.run({ ...입력 });
 *   AiResult   : AI 결과 상자 (생각 중 표시, 데모 배지, 개인정보 가림 안내, 복사·다시 만들기·적용 버튼)
 *   AiStatus   : 지금 데모 모드인지 실제 AI인지 보여 주는 작은 배지
 */
import { html, useState, useEffect, useRef, fmtMoney } from '../lib.js';
import { api } from '../api.js';
import { toast, createStore, useStore } from '../store.js';
import { Icon } from './icons.js';
import { Button, Badge, Callout } from './core.js';
import { Markdown, stripMarkdown } from './markdown.js';
import { Textarea } from './form.js';

export function PiiBanner({ compact, operational }) {
  return html`<div class="pii-banner" role="note">
    <${Icon} name="shield-check" size=${15} />
    <span>${operational
      ? '운영 메모·회의록의 이름과 차트번호는 AI 전송 때만 가명으로 바꿉니다. 복원된 결과를 원문과 대조한 뒤 적용하세요. 진료 기록·주민번호·카드번호는 넣지 마세요.'
      : compact ? '환자 개인정보 입력 금지' : '환자 개인정보(이름·연락처·주민번호·차트번호·진료 내용)는 입력하지 마세요. 감지되면 자동으로 가리거나 전송을 막습니다.'}</span>
  </div>`;
}

// AI 상태(데모 여부)는 여러 화면에서 쓰므로 한 번 불러와 보관
const statusStore = createStore(null);
let statusLoading = false;
export function refreshAiStatus() {
  statusLoading = true;
  return api
    .get('/ai/status')
    .then((s) => statusStore.set(s))
    .catch(() => {})
    .finally(() => (statusLoading = false));
}
export function useAiStatus(feature) {
  const s = useStore(statusStore);
  const [resolved, setResolved] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!s && !statusLoading) refreshAiStatus();
  }, []);
  useEffect(() => {
    if (!feature) return;
    const controller = new AbortController();
    setResolved(null);
    api.get(`/ai/status?feature=${encodeURIComponent(feature)}`, { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setResolved({ feature, source: s, attempt, value }); })
      .catch((error) => {
        if (!controller.signal.aborted) setResolved({ feature, source: s, attempt, value: { error: error.message } });
      });
    return () => controller.abort();
  }, [feature, s, attempt]);
  const value = resolved && resolved.feature === feature && resolved.source === s && resolved.attempt === attempt ? resolved.value : null;
  return feature ? { ...value, retry: () => setAttempt((n) => n + 1) } : s;
}

export function aiStatusReady(status) {
  return !status?.error && ['api', 'demo'].includes(status?.execution?.mode);
}

const DEMO_REASON = {
  explicit_demo: '데모 공급자를 직접 선택했습니다.',
  key_missing: '선택한 공급자의 키가 없어 예시로 응답합니다.',
  key_unreadable: '저장된 키를 읽을 수 없어 예시로 응답합니다. 키를 다시 저장해 주세요.',
};

export function AiExecution({ execution, before = false }) {
  if (!execution) return null;
  const e = execution;
  return html`<div class="stack sm ai-disclosure" data-ai-phase=${before ? 'before' : 'after'} data-ai-mode=${e.mode} data-ai-provider=${e.provider} data-ai-model=${e.model || ''} data-demo-reason=${e.demoReason || ''} style=${{ wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>
    <div><${Badge} color=${e.mode === 'demo' ? 'amber' : e.mode === 'error' ? 'red' : 'purple'}>${e.mode === 'demo' ? '데모 예시' : e.mode === 'error' ? '실행 불가 · 오류' : before ? '실제 API 사용 예정' : '실제 API 응답'}</${Badge}></div>
    <div>${before ? '저장된 실행 경로' : '이번 실행 경로'}: ${e.provider} · 모델 ${e.model || (e.provider === 'demo' ? '사용 안 함 (데모)' : before ? '기능별 저장 모델' : '미확인')} · 주소 ${e.address || '외부 전송 없음'}</div>
    ${e.demoReason ? html`<div>${DEMO_REASON[e.demoReason] || e.demoReason} 실제 API 응답이 아닙니다.</div>` : null}
    ${e.mode === 'error' ? html`<div>설정이나 연결 오류를 해결한 뒤 다시 실행하세요. 데모 성공으로 바꾸지 않습니다.</div>` : null}
  </div>`;
}

export function AiCapabilities() {
  return html`<p class="ai-disclosure ai-capabilities muted" data-ai-capabilities="text-only"><span class="ai-phrase">텍스트만 지원합니다.</span> <span class="ai-phrase">음성은 지원하지 않습니다.</span> <span class="ai-phrase">구독 연결은 보류합니다.</span> 공급자별 사용 한도와 <span class="ai-phrase">입력·응답 보관 조건은</span> 미확인입니다. 취소하면 요청과 <span class="ai-phrase">늦은 결과를</span> 중단합니다. 공급자 과금의 취소·환불은 <span class="ai-phrase">보장하지 않습니다.</span></p>`;
}

export function aiUsageCost(usage) {
  return usage.costKrw == null || usage.priced === false
    ? html`<span class="ai-disclosure ai-cost-disclosure" data-ai-cost="unpriced">미산정</span>`
    : fmtMoney(usage.costKrw);
}

export function AiRequestInfo({ ai }) {
  const error = ai.status?.error;
  const loading = !ai.status?.execution && !error;
  return html`<div class="stack sm" data-ai-feature=${ai.feature}>
    <div class="ai-disclosure" data-ai-readiness=${loading ? 'loading' : aiStatusReady(ai.status) ? 'ready' : 'error'} aria-live="polite" aria-busy=${loading ? 'true' : 'false'} style=${{ wordBreak: 'keep-all', overflowWrap: 'anywhere' }}>
      ${error ? html`<${Callout} kind="danger">저장된 실행 경로를 확인하지 못했습니다. ${error}
        <div class="ai-status-recovery"><${Button} data-ai-status-retry="true" onClick=${ai.status.retry}>다시 확인</${Button}></div>
      </${Callout}>` : loading ? html`<p class="muted" role="status">저장된 실행 경로를 <span class="ai-phrase">확인하고 있습니다.</span></p>`
        : !ai.result && !ai.error ? html`<${AiExecution} execution=${ai.status.execution} before />` : null}
    </div>
    <${AiCapabilities} />
  </div>`;
}

export function AiResultMeta({ ai }) {
  const r = ai.result;
  if (ai.busy) return html`<${Button} data-ai-local-cancel="true" onClick=${() => ai.cancel()}>취소</${Button}>`;
  return html`<div class="stack sm">
    <${AiExecution} execution=${r?.execution || ai.error?.data?.execution} />
    ${r?.usage ? html`<span class="small muted">${r.usage.inputTokens + r.usage.outputTokens}토큰 · ${aiUsageCost(r.usage)}</span>` : null}
  </div>`;
}

export function AiStatus({ feature }) {
  const s = useAiStatus(feature);
  if (!s) return null;
  if (s.error) return html`<${Callout} kind="danger">${s.error}</${Callout}>`;
  if (feature) return html`<${AiExecution} execution=${s.execution} before />`;
  const e = s.execution;
  return html`<${Badge} color=${e?.mode === 'error' ? 'red' : e?.mode === 'demo' ? 'amber' : 'purple'} title=${e ? `${e.provider} · ${e.address || '외부 전송 없음'} · ${DEMO_REASON[e.demoReason] || '저장된 설정 기준이며 연결 성공을 뜻하지 않습니다.'}` : s.providerLabel}>${e?.mode === 'error' ? 'AI 설정 오류' : s.demo ? '데모 모드' : `${s.providerLabel} · API 예정`}</${Badge}>`;
}

/**
 * AI 실행 도우미
 * @param {string} feature 서버에 등록된 AI 기능 이름 (예: 'board.polish')
 */
export function useAI(feature, sourceState) {
  const status = useAiStatus(feature);
  const [state, setState] = useState({ busy: false, result: null, error: null, lastInput: null });
  const active = useRef(null);
  const current = useRef();
  current.current = JSON.stringify(sourceState);
  const cancel = (message = 'AI 요청을 취소했습니다.') => {
    active.current?.controller.abort();
    active.current = null;
    setState({ busy: false, result: null, error: { message, kind: 'local_cancel' }, lastInput: null });
  };
  useEffect(() => {
    const leave = () => cancel();
    window.addEventListener('hashchange', leave);
    return () => {
      window.removeEventListener('hashchange', leave);
      active.current?.controller.abort();
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (active.current && active.current.source !== current.current) cancel('입력이나 원문이 바뀌었습니다. 현재 내용으로 AI를 다시 실행해 주세요.');
  }, [current.current]);
  const isCurrent = (request) => active.current === request && !request.controller.signal.aborted && request.source === current.current;
  const run = async (input) => {
    if (!aiStatusReady(status)) return null;
    active.current?.controller.abort();
    const request = { controller: new AbortController(), source: current.current, input: structuredClone(input), result: null };
    active.current = request;
    setState({ busy: true, result: null, error: null, lastInput: input });
    try {
      const result = await api.post('/ai/run', { feature, input }, { signal: request.controller.signal });
      if (!isCurrent(request)) return null;
      request.result = result;
      setState({ busy: false, result, error: null, lastInput: input });
      if (result.notice && /예산/.test(result.notice)) refreshAiStatus();
      return result;
    } catch (error) {
      if (!isCurrent(request)) return null;
      setState((s) => ({ ...s, busy: false, error }));
      return null;
    }
  };
  const validate = async (expected = state.result) => {
    const request = active.current;
    if (!request?.result || expected?.assertion !== request.result.assertion || !isCurrent(request)) return false;
    try {
      await api.post('/ai/revalidate', { feature, input: request.input, assertion: request.result.assertion }, { signal: request.controller.signal });
      return isCurrent(request);
    } catch (error) {
      if (isCurrent(request)) cancel(error.message);
      return false;
    }
  };
  return {
    ...state,
    feature,
    status,
    ready: aiStatusReady(status),
    run,
    cancel,
    validate,
    retry: () => state.lastInput && run(state.lastInput),
    reset: () => {
      active.current?.controller.abort();
      active.current = null;
      setState({ busy: false, result: null, error: null, lastInput: null });
    },
    setText: (text) => setState((s) => ({ ...s, result: s.result ? { ...s.result, text } : s.result })),
  };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // http 접속(원내 IP)에서는 clipboard API가 막힐 수 있어 예전 방식으로 복사
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast.success('복사했습니다.');
}
export { copyText };

/**
 * AI 결과 상자
 * @param ai          useAI() 결과
 * @param onApply     [적용] 버튼을 눌렀을 때 (결과 글, 결과 전체)
 * @param applyLabel  [적용] 버튼 이름 (예: '본문에 넣기')
 * @param editable    결과를 바로 고칠 수 있게 할지
 * @param plain       복사할 때 마크다운 기호를 뺄지 (문자 메시지 등)
 */
export function AiResult({ ai, onApply, applyLabel = '적용하기', editable = false, plain = false, title = 'AI 초안', extra, hideCopy }) {
  const [editing, setEditing] = useState(false);
  const [applying, setApplying] = useState(false);
  if (!ai.busy && !ai.result && !ai.error) return null;
  if (ai.busy) {
    return html`<div class="ai-panel" aria-live="polite">
      <div class="ai-thinking"><span class="ai-dots"><span></span><span></span><span></span></span> AI가 작성하고 있습니다… (보통 5~20초)</div>
      <${Button} data-ai-local-cancel="true" onClick=${() => ai.cancel()}>취소</${Button}>
    </div>`;
  }
  if (ai.error) {
    const pii = ai.error.data && ai.error.data.pii;
    return html`<${Callout} kind=${pii ? 'warn' : 'danger'} title=${pii ? '개인정보 감지' : 'AI 오류'}>
      ${ai.error.message}
      <${AiExecution} execution=${ai.error.data?.execution} />
      ${ai.error.kind === 'local_cancel' ? html`<p class="ai-disclosure ai-cost-disclosure" data-ai-local-cancel-notice="true"><span class="ai-phrase">늦게 도착한 결과는</span> <span class="ai-phrase">적용하지 않습니다.</span> 이미 발생한 공급자 비용이 <span class="ai-phrase">환불되는 것은 아닙니다.</span></p>` : null}
      ${!pii && ai.lastInput && ai.retry ? html`<div class="mt-2"><${Button} size="sm" icon="refresh-cw" data-ai-unready=${!ai.ready ? 'true' : undefined} disabled=${!ai.ready} onClick=${ai.retry}>다시 시도</${Button}></div>` : null}
    </${Callout}>`;
  }
  const r = ai.result;
  const text = r.text || '';
  return html`<div class="ai-panel" aria-live="polite">
    <div class="ai-panel-head">
      <${Icon} name="sparkles" size=${15} />
      <span>${title}</span>
      ${r.demo ? html`<${Badge} color="amber">데모 예시</${Badge}>` : html`<${Badge} color="purple" title=${r.model}>${r.tier === 'smart' ? '상위 모델' : '빠른 모델'}</${Badge}>`}
      <span class="grow"></span>
      ${r.usage ? html`<span class="small muted num" title="예상 비용">${r.usage.inputTokens + r.usage.outputTokens}토큰 · ${aiUsageCost(r.usage)}</span>` : null}
    </div>
    <div class="ai-panel-body stack">
      <${AiExecution} execution=${r.execution} />
      ${r.pii && r.pii.message ? html`<${Callout} kind="warn" icon="shield-check">${r.pii.message}</${Callout}>` : null}
      ${r.notice ? html`<${Callout} kind="info">${r.notice}</${Callout}>` : null}
      ${editable && editing
        ? html`<${Textarea} rows=${14} value=${text} onInput=${(e) => ai.setText(e.target.value)} aria-label="AI 결과 고치기" />`
        : html`<${Markdown} text=${text} />`}
      ${extra}
      <div class="row wrap">
        ${onApply ? html`<${Button} variant="primary" icon="check" loading=${applying} onClick=${async () => {
          setApplying(true);
          try { if (await ai.validate()) await onApply(text, r, ai.validate); }
          finally { setApplying(false); }
        }}>${applyLabel}</${Button}>` : null}
        ${!hideCopy ? html`<${Button} icon="copy" onClick=${async () => { if (await ai.validate()) await copyText(plain ? stripMarkdown(text) : text); }}>복사</${Button}>` : null}
        ${editable ? html`<${Button} icon=${editing ? 'eye' : 'pencil'} onClick=${() => setEditing(!editing)}>${editing ? '미리보기' : '직접 고치기'}</${Button}>` : null}
        <${Button} variant="ghost" icon="refresh-cw" data-ai-unready=${!ai.ready ? 'true' : undefined} disabled=${!ai.ready} onClick=${ai.retry}>다시 만들기</${Button}>
      </div>
      <p class="small muted">AI 초안은 틀릴 수 있습니다. 사실·금액·날짜는 꼭 확인한 뒤 사용하세요.</p>
    </div>
  </div>`;
}

/** AI 실행 버튼 (보라색) */
export function AiButton({ ai, children = 'AI로 만들기', ...rest }) {
  return html`<${Button} variant="ai" icon="sparkles" ...${rest} data-ai-unready=${ai && !ai.ready ? 'true' : undefined} disabled=${rest.disabled || rest.loading || (ai && !ai.ready)}>${children}</${Button}>`;
}

