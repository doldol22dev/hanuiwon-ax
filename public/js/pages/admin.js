/*
 * 이 파일이 하는 일: [H. 관리] 화면 — 병원 정보, 사용자·권한, AI 설정, AI 사용량, 백업·복원, 활동 기록, 시스템·초기화
 *
 *   #/admin/clinic   병원 정보 (AI 문구·인쇄 머리글에 쓰임)
 *   #/admin/users    사용자·권한
 *   #/admin/ai       AI 설정 (공급자, API 키, 모델, 기능별 등급, 예산, 가격표)
 *   #/admin/usage    AI 사용량·비용 (실장도 볼 수 있음)
 *   #/admin/backup   백업·복원
 *   #/admin/audit    활동 기록
 *   #/admin/system   접속 주소, 보안 설정, 데모 데이터 초기화
 */
import { html, useState, useEffect, useRef, fmtDateTime, fmtNumber, fmtMoney, fmtBytes, fmtDate, toQuery, todayStr, cx } from '../lib.js';
import { api } from '../api.js';
import { navigate, setQuery } from '../router.js';
import { can, toast, confirmDialog, session, sessionStore, useStore } from '../store.js';
import { refreshClinic } from '../clinic.js';
import { ProfileSelection, FEATURE_LABELS } from '../ui/profile.js';
import { catalogOptions } from '../catalogs.js';
import {
  PageHeader, Card, Button, Badge, Icon, Tabs, Seg, Modal, Field, Input, Textarea, Select, Checkbox, FormGrid,
  useApi, useForm, Loading, ErrorState, EmptyState, DataTable, Pagination, Menu, Callout, Stat, Avatar, refreshAiStatus, AiExecution, AiCapabilities,
} from '../ui/index.js';

const TABS = [
  { value: 'clinic', label: '병원 정보', icon: 'building-2', role: 'admin' },
  { value: 'profile', label: '업종·사용 기능', icon: 'list-checks', role: 'admin' },
  { value: 'users', label: '사용자·권한', icon: 'users', role: 'admin' },
  { value: 'ai', label: 'AI 설정', icon: 'sparkles', role: 'admin' },
  { value: 'usage', label: 'AI 사용량', icon: 'chart-column', role: 'manager' },
  { value: 'backup', label: '백업·복원', icon: 'database', role: 'admin' },
  { value: 'audit', label: '활동 기록', icon: 'history', role: 'admin' },
  { value: 'system', label: '시스템·초기화', icon: 'monitor', role: 'admin' },
];

// =============== 업종·사용 기능 ===============
function ProfileTab() {
  const { profile: initial } = useStore(sessionStore);
  const [value, setValue] = useState(() => ({
    configVersion: initial.configVersion, industry: initial.industry,
    configuration: initial.configuration, features: { ...initial.features },
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const profile = await api.put('/admin/profile', value);
      await refreshClinic();
      refreshAiStatus();
      sessionStore.set((s) => ({ ...s, profile }));
      toast.success('업종과 사용 기능을 저장했습니다.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<form onSubmit=${save} class="stack lg">
    <${Card} title="업종·사용 기능" sub=${`현재 ${initial.industryLabel} · 설정 형식 ${initial.configVersion} · 업종 기본값 ${initial.profileVersion}`}>
      <div class="stack">
        <${ProfileSelection} value=${value} onChange=${setValue} />
        <p class="small muted">기존 기능 값은 그대로 저장됩니다. 업종을 바꾸거나 아래 버튼을 누르면 업종 기본값을 따릅니다. 기능을 켜도 직원의 권한이 늘어나지는 않습니다.</p>
        <${Button} onClick=${() => setValue((v) => ({ ...v, features: {} }))}>사용 기능을 업종 기본값으로</${Button}>
        <${Callout} kind="info">시설 전체를 끄면 하위 기능도 꺼지고, 장비·점검을 끄면 멸균 회차·BI 기록도 꺼집니다. 기존 자료는 지우지 않습니다.</${Callout}>
        <${FormGrid}>
          ${Object.entries(FEATURE_LABELS).map(([key, label]) => html`<${Field} label=${label} key=${key}>
            <${Select} name=${key} value=${value.features[key] === undefined ? '' : String(value.features[key])}
              options=${[{ value: '', label: '업종 기본값 따르기' }, { value: 'true', label: '사용' }, { value: 'false', label: '사용 안 함' }]}
              onChange=${(e) => {
                const features = { ...value.features };
                if (e.target.value === '') delete features[key];
                else features[key] = e.target.value === 'true';
                setValue({ ...value, features });
              }} />
          </${Field}>`)}
        </${FormGrid}>
        ${error ? html`<${Callout} kind="danger" title="설정을 저장하지 못했습니다">${error} 입력값을 확인하고 다시 저장해 주세요.</${Callout}>` : null}
        <div><${Button} type="submit" variant="primary" loading=${busy}>업종·사용 기능 저장</${Button}></div>
      </div>
    </${Card}>
    <${Card} title="제품 연결 상태">
      <div class="stack sm">
        <div>매뉴얼 연결: ${initial.connections.manuals.status === 'reserved' ? '예약 · 미지원' : '사용 안 함'} (연결되지 않음)</div>
        <div>진료 연결: ${initial.connections.clinical.status === 'reserved' ? '예약 · 미지원' : '사용 안 함'} (연결되지 않음)</div>
      </div>
    </${Card}>
  </form>`;
}

// =============== 병원 정보 ===============
function ClinicTab() {
  const { data, loading, error, reload } = useApi('/admin/clinic');
  if (error) return html`<${ErrorState} error=${error} onRetry=${reload} />`;
  if (loading || !data) return html`<${Loading} />`;
  return html`<${ClinicForm} initial=${data} />`;
}

function ClinicForm({ initial }) {
  const f = useForm(initial);
  const save = f.submit(async (v) => {
    const saved = await api.put('/admin/clinic', v);
    f.setValues(saved);
    await refreshClinic();
    sessionStore.set((s) => ({ ...s, clinicName: v.name }));
    toast.success('병원 정보를 저장했습니다.');
  });
  return html`<${Card} title="병원 기본 정보" sub="전화 응대 스크립트·안내문 AI와 인쇄 머리글에 쓰입니다." footer=${html`<${Button} variant="primary" loading=${f.busy} onClick=${save}>저장</${Button}>`}>
    <${FormGrid}>
      <${Field} label="병원 이름" required error=${f.errors.name}><${Input} ...${f.bind('name')} placeholder="예: 하늘한의원" /></${Field}>
      <${Field} label="대표자(원장) 이름"><${Input} ...${f.bind('representative')} placeholder="예: 이정훈" /></${Field}>
      <${Field} label="대표 전화" hint="병원 대표번호는 개인정보 필터에서 제외됩니다."><${Input} ...${f.bind('phone')} placeholder="02-000-0000" /></${Field}>
      <${Field} label="대표 이메일"><${Input} ...${f.bind('email')} placeholder="예: clinic@example.test" /></${Field}>
      <${Field} label="주소" full><${Input} ...${f.bind('address')} placeholder="병원의 도로명 주소와 층수" /></${Field}>
      <${Field} label="진료 시간" full><${Textarea} rows=${3} ...${f.bind('hours')} placeholder="확인된 요일별 진료 시간과 점심시간" /></${Field}>
      <${Field} label="주차 안내" full><${Textarea} rows=${2} ...${f.bind('parking')} placeholder="확인된 주차 위치와 이용 방법" /></${Field}>
      <${Field} label="오시는 길" full><${Textarea} rows=${2} ...${f.bind('directions')} placeholder="가까운 정류장과 건물 입구 안내" /></${Field}>
      <${Field} label="보험 일반 안내" full hint="개별 환자 정보가 아닌 일반 안내만 적어 주세요."><${Textarea} rows=${3} ...${f.bind('insuranceNote')} placeholder="병원에서 확인한 일반 안내만 입력" /></${Field}>
      <${Field} label="기타 안내 (AI 참고용)" full hint="병원에서 확인한 정책만 적어 주세요."><${Textarea} rows=${3} ...${f.bind('extra')} placeholder="예: 점심시간 전화 응대 여부는 확인 필요" /></${Field}>
      <${Field} label="회의 기한의 주 종료 요일" hint="미설정이면 ‘이번 주’의 날짜를 자동으로 정하지 않습니다.">
        <${Select} name="weekEndsOn" value=${f.values.minutesDue.weekEndsOn ?? ''} onChange=${(e) => f.set('minutesDue', { ...f.values.minutesDue, weekEndsOn: e.target.value === '' ? null : Number(e.target.value) })}
          placeholder="미설정 · 사람이 날짜 확인" options=${['일', '월', '화', '수', '목', '금', '토'].map((day, value) => ({ value, label: `${day}요일` }))} />
      </${Field}>
      <${Field} label="회의 기한의 월말 계산" hint="변경 전 저장된 할 일의 기한은 다시 계산하지 않습니다.">
        <${Select} name="monthEnd" value=${f.values.minutesDue.monthEnd ?? ''} onChange=${(e) => f.set('minutesDue', { ...f.values.minutesDue, monthEnd: e.target.value || null })}
          placeholder="미설정 · 사람이 날짜 확인" options=${[{ value: 'calendar', label: '달력의 마지막 날' }]} />
      </${Field}>
    </${FormGrid}>
  </${Card}>`;
}

// =============== 사용자·권한 ===============
function randomPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  let s = '';
  const arr = new Uint32Array(8);
  crypto.getRandomValues(arr);
  for (let i = 0; i < 5; i++) s += chars[arr[i] % chars.length];
  for (let i = 5; i < 8; i++) s += digits[arr[i] % digits.length];
  return s[0].toUpperCase() + s.slice(1) + '!';
}

function UserEditor({ user, meta, onClose, onSaved }) {
  const f = useForm(
    user
      ? { name: user.name, role: user.role, jobTitle: user.jobTitle, hireDate: user.hireDate || '', color: user.color || '', username: user.username || '', password: '', withLogin: user.hasLogin }
      : { name: '', role: 'staff', jobTitle: meta.jobs.includes(sessionStore.get().profile.industry === 'hanuiwon' ? '간호조무사' : '치과위생사') ? (sessionStore.get().profile.industry === 'hanuiwon' ? '간호조무사' : '치과위생사') : meta.jobs[0] || '', hireDate: '', color: meta.colors[0], username: '', password: randomPassword(), withLogin: true }
  );
  const save = f.submit(async (v) => {
    const body = { name: v.name, role: v.role, jobTitle: v.jobTitle, hireDate: v.hireDate || null, color: v.color };
    if (v.withLogin) {
      body.username = v.username;
      if (v.password) body.password = v.password;
    } else body.username = null;
    const saved = user ? await api.patch(`/admin/users/${user.id}`, body) : await api.post('/admin/users', body);
    toast.success(user ? '저장했습니다.' : `${v.name}님을 추가했습니다.${v.withLogin ? ' 임시 비밀번호를 전달해 주세요.' : ''}`);
    onSaved(saved, v);
  });
  return html`<${Modal}
    open=${true}
    title=${user ? `${user.name} 수정` : '직원 추가'}
    onClose=${onClose}
    busy=${f.busy}
    footer=${html`<${Button} onClick=${onClose}>취소</${Button}><${Button} variant="primary" loading=${f.busy} onClick=${save}>저장</${Button}>`}
  >
    <form class="stack" onSubmit=${save}>
      <${FormGrid}>
        <${Field} label="이름" required error=${f.errors.name}><${Input} ...${f.bind('name')} placeholder="예: 김수진" /></${Field}>
        <${Field} label="직종" hint="업무 직종을 고르세요. 접근 권한은 별도로 선택합니다."><${Select} ...${f.bind('jobTitle')} placeholder="직종 선택" options=${catalogOptions(meta.jobTitles, user?.jobTitleCatalog)} /></${Field}>
        <${Field} label="권한" hint="원장·관리자: 전체 / 실장: 업무 관리·승인 / 직원: 기본 업무"><${Select} ...${f.bind('role')} options=${meta.roles} /></${Field}>
        <${Field} label="입사일" hint="연차 자동 계산에 쓰입니다. 날짜 형식: YYYY-MM-DD (예: 2026-10-19)"><${Input} type="date" ...${f.bind('hireDate')} /></${Field}>
        <${Field} label="근무표 색" full>
          <div class="row wrap">
            ${meta.colors.map(
              (c) => html`<button type="button" class="btn btn-icon btn-sm" aria-label=${`색 ${c}`} aria-pressed=${f.values.color === c ? 'true' : 'false'} onClick=${() => f.set('color', c)} style=${{ background: c, borderColor: f.values.color === c ? 'var(--text)' : c, outline: f.values.color === c ? '2px solid var(--text)' : 'none' }}></button>`
            )}
          </div>
        </${Field}>
      </${FormGrid}>
      <hr class="divider" />
      <${Checkbox} label="로그인 계정 만들기 (이 직원이 직접 접속해서 사용)" ...${f.bind('withLogin', { type: 'checkbox' })} />
      ${f.values.withLogin
        ? html`<${FormGrid}>
            <${Field} label="아이디" required error=${f.errors.username}><${Input} ...${f.bind('username')} placeholder="예: clinic_staff01" autocapitalize="off" spellcheck="false" /></${Field}>
            <${Field} label=${user && user.hasLogin ? '새 임시 비밀번호 (바꿀 때만)' : '임시 비밀번호'} error=${f.errors.password} hint="첫 로그인 때 본인이 바꾸게 됩니다.">
              <div class="row"><${Input} ...${f.bind('password')} placeholder="새 임시 비밀번호: 8자 이상" /><${Button} size="sm" onClick=${() => f.set('password', randomPassword())}>생성</${Button}></div>
            </${Field}>
          </${FormGrid}>`
        : html`<p class="small muted">로그인 계정이 없는 직원은 근무표·연차·교육 기록에만 이름이 나옵니다.</p>`}
    </form>
  </${Modal}>`;
}

function UsersTab() {
  const { data, loading, error, reload } = useApi('/admin/users');
  const [editing, setEditing] = useState(null); // null | 'new' | user
  const [created, setCreated] = useState(null);
  const me = session.user;

  const resetPw = async (u) => {
    const pw = randomPassword();
    if (!(await confirmDialog({ title: `${u.name}님 비밀번호 초기화`, message: `임시 비밀번호를 ${pw} 로 바꿉니다.\n이 직원의 기존 로그인은 모두 끊어지고, 다음 로그인 때 비밀번호를 새로 정하게 됩니다.`, confirmText: '초기화' }))) return;
    try {
      await api.post(`/admin/users/${u.id}/reset-password`, { password: pw });
      setCreated({ name: u.name, username: u.username, password: pw });
      reload();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const toggleActive = async (u) => {
    const deactivate = u.status === 'active';
    if (deactivate && !(await confirmDialog({ title: `${u.name}님을 비활성화할까요?`, message: '퇴사 등으로 더 이상 쓰지 않는 계정을 비활성화합니다. 기록은 남고, 로그인은 즉시 막힙니다.', danger: true, confirmText: '비활성화' }))) return;
    try {
      await api.patch(`/admin/users/${u.id}`, { status: deactivate ? 'inactive' : 'active' });
      toast.success(deactivate ? '비활성화했습니다.' : '다시 활성화했습니다.');
      reload();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const unlock = async (u) => {
    await api.post(`/admin/users/${u.id}/unlock`);
    toast.success('잠금을 풀었습니다.');
    reload();
  };

  return html`
    <${Card}
      title="사용자·권한"
      sub=${data ? `${data.users.filter((u) => u.status === 'active').length}명 사용 중` : ''}
      flush
      actions=${html`<${Button} variant="primary" icon="user-plus" size="sm" onClick=${() => setEditing('new')}>직원 추가</${Button}>`}
    >
      <${DataTable}
        loading=${loading}
        error=${error}
        onRetry=${reload}
        rows=${data && data.users}
        rowClass=${(u) => (u.status === 'inactive' ? 'muted' : '')}
        columns=${[
          { key: 'name', label: '이름', render: (u) => html`<div class="row"><${Avatar} name=${u.name} color=${u.color} size="sm" /><span class="strong">${u.name}</span>${u.id === me.id ? html`<${Badge} color="blue">나</${Badge}>` : null}${u.isDemo ? html`<${Badge}>데모</${Badge}>` : null}</div>` },
          { key: 'jobTitle', label: '직종', render: (u) => u.jobTitleCatalog?.name || u.jobTitle },
          { key: 'role', label: '권한', render: (u) => html`<${Badge} color=${u.role === 'admin' ? 'purple' : u.role === 'manager' ? 'blue' : 'gray'}>${u.roleLabel}</${Badge}>` },
          { key: 'username', label: '로그인', render: (u) => (u.hasLogin ? html`<span class="num">${u.username}</span>${u.locked ? html` <${Badge} color="red">잠김</${Badge}>` : ''}${u.mustChangePassword ? html` <${Badge} color="amber">비번 변경 대기</${Badge}>` : ''}` : html`<span class="muted small">계정 없음</span>`) },
          { key: 'hireDate', label: '입사일', render: (u) => (u.hireDate ? fmtDate(u.hireDate, { long: true, weekday: false }) : '') },
          { key: 'lastLoginAt', label: '최근 로그인', render: (u) => html`<span class="small muted">${u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : '-'}</span>` },
          { key: 'status', label: '상태', render: (u) => (u.status === 'active' ? html`<${Badge} color="green" dot>사용</${Badge}>` : html`<${Badge}>비활성</${Badge}>`) },
          {
            key: 'actions',
            label: '',
            class: 'actions',
            render: (u) => html`<${Menu} items=${[
              { label: '수정', icon: 'pencil', onClick: () => setEditing(u) },
              { label: '비밀번호 초기화', icon: 'key-round', onClick: () => resetPw(u), hidden: !u.hasLogin },
              { label: '잠금 해제', icon: 'lock', onClick: () => unlock(u), hidden: !u.locked },
              '-',
              { label: u.status === 'active' ? '비활성화 (퇴사)' : '다시 활성화', icon: 'circle-x', danger: u.status === 'active', onClick: () => toggleActive(u), hidden: u.id === me.id },
            ]} />`,
          },
        ]}
      />
    </${Card}>
    <${Callout} kind="info" class="mt-4">직원 정보는 업무에 꼭 필요한 최소한(이름, 직종, 권한, 입사일)만 저장합니다. 주민번호·연락처·주소는 저장하지 않습니다.</${Callout}>
    ${editing
      ? html`<${UserEditor}
          user=${editing === 'new' ? null : editing}
          meta=${data}
          onClose=${() => setEditing(null)}
          onSaved=${(saved, v) => {
            const isNew = editing === 'new';
            setEditing(null);
            reload();
            if ((isNew || v.password) && v.withLogin && v.password) setCreated({ name: v.name, username: v.username, password: v.password });
          }}
        />`
      : null}
    ${created
      ? html`<${Modal} open=${true} size="sm" title="임시 비밀번호" onClose=${() => setCreated(null)} footer=${html`<${Button} variant="primary" onClick=${() => setCreated(null)}>확인했습니다</${Button}>`}>
          <div class="stack">
            <p>${created.name}님에게 아래 정보를 직접 전달해 주세요. 이 창을 닫으면 다시 볼 수 없습니다.</p>
            <div class="card"><div class="card-body">
              <div class="row between"><span class="muted">아이디</span><strong class="num">${created.username}</strong></div>
              <div class="row between mt-2"><span class="muted">임시 비밀번호</span><strong class="num">${created.password}</strong></div>
            </div></div>
            <p class="small muted">첫 로그인 때 본인만 아는 비밀번호로 바꾸게 됩니다.</p>
          </div>
        </${Modal}>`
      : null}
  `;
}

// =============== AI 설정 ===============
function KeyRow({ p, info, provider, connection, onChanged, onConnection }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState(null);
  const active = useRef(null);
  const version = useRef(connection?.configVersion);
  version.current = connection?.configVersion;
  useEffect(() => {
    setTest(null);
    active.current?.abort();
    active.current = null;
    return () => { active.current?.abort(); active.current = null; };
  }, [connection?.configVersion]);
  const saveKey = async () => {
    setBusy(true);
    try {
      const saved = await api.put('/admin/ai/key', { provider: p, key: key.trim() });
      setKey('');
      toast.success('API 키를 저장했습니다. (서버에 암호화되어 저장됨)');
      onChanged(saved);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    if (!(await confirmDialog({ title: `${provider.label} 키를 삭제할까요?`, danger: true, confirmText: '삭제' }))) return;
    try {
      const saved = await api.del(`/admin/ai/key/${p}`);
      toast.success('키를 삭제했습니다.');
      onChanged(saved);
    } catch (e) { toast.error(e.message); }
  };
  const runTest = async () => {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    const testedVersion = version.current;
    setTest({ busy: true });
    try {
      const r = await api.post('/admin/ai/test', { provider: p }, { signal: controller.signal });
      if (active.current !== controller || controller.signal.aborted || version.current !== testedVersion) return;
      onConnection(p, r.connection);
      setTest(null);
    } catch (e) {
      if (active.current !== controller || controller.signal.aborted || version.current !== testedVersion) return;
      if (e.data?.connection) onConnection(p, e.data.connection);
      setTest({ msg: e.message });
    } finally {
      if (active.current === controller) active.current = null;
    }
  };
  const cancelTest = async () => {
    active.current?.abort();
    active.current = null;
    setTest({ msg: html`<span class="ai-phrase">연결 확인을 취소했습니다.</span> <span class="ai-phrase">늦은 성공은 적용하지 않습니다.</span> <span class="ai-phrase">비용 환불은 보장하지 않습니다.</span>` });
    try { onChanged(await api.get('/admin/ai')); } catch (e) { toast.error(e.message); }
  };
  return html`<div class="stack sm" data-key-provider=${p} data-key-state=${info.state} data-connection-state=${connection?.state} style=${{ padding: '14px 0', borderTop: '1px solid var(--border)' }}>
    <div class="row wrap">
      <strong class="grow">${provider.label}</strong>
      ${info.saved
        ? info.readable
          ? html`<${Badge} color="green" dot>키 저장됨</${Badge}>`
          : html`<${Badge} color="red" title="다른 PC에서 복원한 경우 등">읽을 수 없음 — 다시 입력하세요</${Badge}>`
        : html`<${Badge}>키 없음</${Badge}>`}
      <a class="small" href=${provider.keyUrl} target="_blank" rel="noopener noreferrer">키 발급 페이지 <${Icon} name="external-link" size=${12} /></a>
    </div>
    ${connection ? html`<div class="stack sm ai-disclosure ai-admin-disclosure" data-ai-admin-disclosure="connection" style=${{ overflowWrap: 'anywhere' }}>
      <div><${Badge} color=${connection.selected ? 'purple' : 'gray'}>${connection.selected ? '저장된 선택 공급자' : '선택되지 않음'}</${Badge}> <${Badge} color=${connection.state === 'confirmed' ? 'green' : connection.state === 'failed' ? 'red' : 'gray'}>${test?.busy ? '연결 확인 중 · 아직 미확인' : connection.state === 'confirmed' ? '연결 확인됨' : connection.state === 'failed' ? '연결 확인 실패' : '연결 미확인'}</${Badge}></div>
      <div>저장된 주소: ${connection.address} · 빠른 모델: ${connection.models.fast} · 상위 모델: ${connection.models.smart}</div>
      ${connection.testedAt ? html`<div>최근 확인: ${fmtDateTime(connection.testedAt)} · 시험 모델 ${connection.testedModel || '-'}${connection.kind ? ` · 오류 ${connection.kind}` : ''}</div>` : null}
      <div>연결 확인은 저장된 빠른 모델만 시험하며 <span class="ai-phrase">상위 모델의 성공을 뜻하지 않습니다.</span> 키 저장만으로 <span class="ai-phrase">공급자가 선택되거나</span> <span class="ai-phrase">연결이 확인되지는 않습니다.</span></div>
    </div>` : null}
    <p class="ai-disclosure ai-admin-disclosure muted" data-ai-admin-disclosure="transmission">연결 테스트는 저장된 설정으로 고정된 무해한 <span class="ai-phrase">가짜 문장을</span> 전송하며 <span class="ai-phrase">토큰 비용이 발생할 수 있습니다.</span> <span class="ai-phrase">입력 중인 키·모델·주소는</span> <span class="ai-phrase">사용하지 않습니다.</span> <span class="ai-phrase">키 저장·삭제는</span> <span class="ai-phrase">연결 테스트를 실행하지 않습니다.</span></p>
    <div class="row wrap">
      <${Input} type="password" class="grow" style=${{ maxWidth: '420px' }} value=${key} onInput=${(e) => setKey(e.target.value)} placeholder=${info.saved ? '새 키로 바꾸려면 입력' : 'API 키 붙여넣기'} autocomplete="off" aria-label=${`${provider.label} API 키`} />
      <${Button} size="sm" variant="primary" disabled=${key.trim().length < 10} loading=${busy} onClick=${saveKey}>저장</${Button}>
      <${Button} size="sm" data-ai-unready=${!info.readable ? 'true' : undefined} onClick=${runTest} disabled=${!info.readable || busy} loading=${test?.busy}>연결 테스트</${Button}>
      ${test?.busy ? html`<${Button} size="sm" data-ai-connection-cancel="true" onClick=${cancelTest}>연결 확인 취소</${Button}>` : null}
      ${info.saved ? html`<${Button} size="sm" variant="danger" onClick=${del}>삭제</${Button}>` : null}
    </div>
    ${test && !test.busy ? html`<${Callout} kind="danger" class="ai-disclosure ai-admin-disclosure">${test.msg}</${Callout}>` : null}
  </div>`;
}

function AiTab() {
  const { data, loading, error, reload, setData } = useApi('/admin/ai');
  if (error) return html`<${ErrorState} error=${error} onRetry=${reload} />`;
  if (loading && !data) return html`<${Loading} />`;
  if (data.apiKeyEntryAllowed === false) return html`<${Card} title="공개 데모의 AI 설정">
    <${Callout} kind="info">공개 데모에서는 API 키를 입력하거나 저장할 수 없습니다. 예시 AI만 사용합니다. 실제 API 연결과 사용량 확인은 별도로 발급받은 전용 시험 병원 계정으로 로그인해 주세요.</${Callout}>
  </${Card}>`;
  return html`<${AiForm} data=${data} reload=${reload} setData=${setData} />`;
}

function AiForm({ data, reload, setData }) {
  const [s, setS] = useState(data.settings);
  const [busy, setBusy] = useState(false);
  const upd = (patch) => setS((x) => ({ ...x, ...patch }));
  const updModel = (p, tier, val) => setS((x) => ({ ...x, models: { ...x.models, [p]: { ...x.models[p], [tier]: val } } }));
  const updPrice = (i, patch) => setS((x) => ({ ...x, prices: x.prices.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        ...s,
        monthlyBudgetKrw: Number(s.monthlyBudgetKrw) || 0,
        exchangeRate: Number(s.exchangeRate),
        timeoutSec: Number(s.timeoutSec),
        warnRatio: Number(s.warnRatio) || 0.8,
        prices: s.prices.map((p) => ({ ...p, input: Number(p.input), output: Number(p.output), cached: Number(p.cached) || 0 })),
      };
      const r = await api.put('/admin/ai', body);
      setData(r);
      setS(r.settings);
      refreshAiStatus();
      toast.success('AI 설정을 저장했습니다.');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const resetPrices = async () => {
    if (!(await confirmDialog({ title: '가격표를 기본값으로 되돌릴까요?', message: `기본값은 ${data.settings.pricesCheckedAt || ''} 기준 공식 가격입니다.` }))) return;
    const r = await api.post('/admin/ai/reset-prices');
    setData(r);
    setS((draft) => ({ ...draft, prices: r.settings.prices, pricesCheckedAt: r.settings.pricesCheckedAt }));
    toast.success('가격표를 되돌렸습니다.');
  };

  const providerKeys = Object.keys(data.providers).filter((p) => p !== 'demo');
  const modelOptions = (p) => s.prices.filter((x) => x.provider === p).map((x) => x.model);
  const b = data.budget;
  const dirty = JSON.stringify(s) !== JSON.stringify(data.settings);
  const keyChanged = (saved) => { setData(saved); refreshAiStatus(); };
  const connectionChanged = (p, connection) => setData((saved) => {
    if (saved.connections[p].configVersion !== connection.configVersion) return saved;
    return { ...saved, connections: { ...saved.connections, [p]: connection } };
  });

  return html`<div class="stack lg">
    <${Callout} kind="info" title="API 키는 이 서버에만 암호화되어 저장됩니다.">브라우저(직원 PC)로는 절대 전송되지 않습니다. 키 발급 방법은 docs/LLM_GUIDE.md 를 참고하세요.</${Callout}>
    <${AiExecution} execution=${data.execution} before />
    <${AiCapabilities} />
    <${Callout} class="ai-disclosure ai-admin-disclosure" kind=${dirty ? 'warn' : 'info'} title=${dirty ? '미저장 변경이 있습니다' : '저장된 설정을 표시하고 있습니다'}>
      <div><span class="ai-phrase">실행과 연결 테스트는</span> <span class="ai-phrase">저장된 설정을 사용합니다.</span></div>
      <div>공급자: ${data.settings.provider} · 빠른 모델: ${data.settings.models[data.settings.provider]?.fast || '데모'} · 상위 모델: ${data.settings.models[data.settings.provider]?.smart || '데모'}</div>
      ${dirty ? html`<div><span class="ai-phrase">저장 전에는 편집값을 쓰지 않습니다.</span><div>편집 중 공급자: ${s.provider} · 빠른 모델: ${s.models[s.provider]?.fast || '데모'} · 상위 모델: ${s.models[s.provider]?.smart || '데모'}</div><span class="ai-phrase">키 저장은 편집값 저장과 다릅니다.</span></div>` : null}
    </${Callout}>

    <${Card} title="AI 공급자" sub=${html`<span class="ai-disclosure ai-admin-disclosure" data-ai-admin-disclosure="provider-save">선택을 바꾼 뒤 AI 설정 저장을 눌러야 <span class="ai-phrase">실행에 반영됩니다.</span></span>`}>
      <div class="grid grid-4">
        ${Object.entries(data.providers).map(
          ([p, info]) => html`<button type="button" class=${cx('card interactive')} style=${{ textAlign: 'left', padding: '14px', borderColor: s.provider === p ? 'var(--accent)' : undefined, boxShadow: s.provider === p ? 'var(--focus)' : undefined, background: 'var(--surface)', cursor: 'pointer' }} aria-pressed=${s.provider === p ? 'true' : 'false'} onClick=${() => upd({ provider: p })}>
            <div class="row between"><strong>${info.label}</strong>${s.provider === p ? html`<${Icon} name="circle-check" size=${16} class="success-text" />` : null}</div>
            <div class="small muted mt-1">${p === 'demo' ? '비용 없음 · 예시 응답' : data.keys[p]?.saved ? (data.keys[p].readable ? '키 저장됨' : '키 다시 입력 필요') : '키 필요'}</div>
            <div class="ai-disclosure ai-admin-disclosure mt-1" data-ai-admin-disclosure="selection">${data.settings.provider === p ? '저장된 선택' : '저장된 설정에서는 미선택'}${s.provider === p && dirty ? ' · 편집 중 선택' : ''}</div>
          </button>`
        )}
      </div>
    </${Card}>

    <${Card} title="API 키">
      ${providerKeys.map((p) => html`<${KeyRow} key=${p} p=${p} info=${data.keys[p]} connection=${data.connections[p]} provider=${data.providers[p]} onChanged=${keyChanged} onConnection=${connectionChanged} />`)}
    </${Card}>

    <${Card} title="예산과 비용" class="ai-budget-card">
      <p class=${b.usedKrw == null ? 'ai-disclosure ai-cost-disclosure muted' : 'small muted'} data-ai-cost=${b.usedKrw == null ? 'admin-budget' : undefined} style=${{ margin: '0 0 16px' }}>
        이번 달 사용 ${b.usedKrw == null ? html`미산정 · 확인된 소계 ${fmtMoney(b.knownUsedKrw)} · <span class="ai-phrase">미산정 ${b.unpricedCalls}회</span>` : fmtMoney(b.usedKrw)}${b.limitKrw ? ` / 예산 ${fmtMoney(b.limitKrw)}` : ''}
        ${b.usedKrw == null ? html`<br />총비용이 미산정이므로 <span class="ai-phrase">예산 이내인지 확인할 수 없습니다.</span>${b.over ? html` <span class="ai-phrase">확인된 소계만으로도 예산을 넘었습니다.</span>` : null}` : null}
      </p>
      <${FormGrid}>
        <${Field} label="월 예산 (원)" hint="0이면 한도 없음. 매월 1일에 새로 계산됩니다.">
          <${Input} type="number" min="0" step="1000" placeholder="예: 10000 (원)" value=${s.monthlyBudgetKrw} onInput=${(e) => upd({ monthlyBudgetKrw: e.target.value })} />
        </${Field}>
        <${Field} label="예산을 넘으면">
          <${Seg} value=${s.budgetAction} onChange=${(v) => upd({ budgetAction: v })} items=${[{ value: 'block', label: 'AI 사용 차단' }, { value: 'warn', label: '경고만 표시' }]} />
        </${Field}>
        <${Field} label="환율 (1달러 = 원)" hint="비용 계산용. 가격은 달러로 매겨집니다.">
          <${Input} type="number" min="100" step="1" placeholder="예: 1400 (원/달러)" value=${s.exchangeRate} onInput=${(e) => upd({ exchangeRate: e.target.value })} />
        </${Field}>
        <${Field} label="응답 대기 시간 (초)" hint="이 시간이 지나면 중단하고 안내합니다.">
          <${Input} type="number" min="10" max="300" placeholder="예: 60 (초)" value=${s.timeoutSec} onInput=${(e) => upd({ timeoutSec: e.target.value })} />
        </${Field}>
        <${Field} label="개인정보가 감지되면" full hint="주민등록번호·카드번호는 어느 쪽이든 항상 차단합니다.">
          <${Seg} value=${s.piiMode} onChange=${(v) => upd({ piiMode: v })} items=${[{ value: 'mask', label: '가리고 보내기 (권장)' }, { value: 'block', label: '모두 차단' }]} />
        </${Field}>
      </${FormGrid}>
    </${Card}>

    <${Card} title="모델" sub="빠른 모델: 짧은 문구·분류 / 상위 모델: 긴 문서·요약·근거 답변">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>공급자</th><th>빠른 모델 (fast)</th><th>상위 모델 (smart)</th></tr></thead>
          <tbody>
            ${providerKeys.map(
              (p) => html`<tr>
                <td class="strong">${data.providers[p].label}</td>
                ${['fast', 'smart'].map(
                  (t) => html`<td>
                    <${Input} size="sm" placeholder="공급자가 안내한 정확한 모델 ID" value=${s.models[p][t]} list=${`models-${p}`} onInput=${(e) => updModel(p, t, e.target.value)} aria-label=${`${p} ${t} 모델`} />
                  </td>`
                )}
              </tr>`
            )}
          </tbody>
        </table>
        ${providerKeys.map((p) => html`<datalist id=${`models-${p}`}>${modelOptions(p).map((m) => html`<option value=${m} />`)}</datalist>`)}
      </div>
      ${s.provider === 'openai'
        ? html`<${FormGrid} class="mt-4">
            <${Field} label="OpenAI 생각 정도 (reasoning effort)" hint="low 권장: 빠르고 저렴">
              <${Select} value=${s.openaiReasoningEffort} onChange=${(e) => upd({ openaiReasoningEffort: e.target.value })} options=${['none', 'minimal', 'low', 'medium', 'high']} />
            </${Field}>
            <${Field} label="OpenAI 호환 서버 주소 (선택)" hint=${html`<span class="ai-disclosure ai-admin-disclosure" data-ai-admin-disclosure="address-policy">비우면 공식 주소입니다. 서버 관리자가 허용한 <span class="ai-phrase">정확한 주소만 저장·전송할 수 있습니다.</span></span>`}>
              <${Input} value=${s.openaiBaseUrl} onInput=${(e) => upd({ openaiBaseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
            </${Field}>
          </${FormGrid}>`
        : null}
    </${Card}>

    <${Card} title="기능별 모델 등급" sub="간단한 일은 빠른 모델로 두면 비용이 크게 줄어듭니다." flush>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>기능</th><th>분류</th><th>기본</th><th>사용할 등급</th></tr></thead>
        <tbody>
          ${data.features.map(
            (f) => html`<tr>
              <td>${f.label}</td>
              <td class="muted">${f.group}</td>
              <td class="muted small">${f.defaultTier === 'smart' ? '상위' : '빠른'}</td>
              <td>
                <${Seg}
                  value=${s.featureTiers[f.key] || f.defaultTier}
                  onChange=${(v) => upd({ featureTiers: { ...s.featureTiers, [f.key]: v } })}
                  items=${[{ value: 'fast', label: '빠른' }, { value: 'smart', label: '상위' }]}
                />
              </td>
            </tr>`
          )}
        </tbody>
      </table></div>
    </${Card}>

    <${Card}
      title="가격표 (1백만 토큰당 USD)"
      sub=${`기본값 확인일: ${data.settings.pricesCheckedAt || '-'} · 공식 가격이 바뀌면 여기서 고치세요.`}
      flush
      actions=${html`<${Button} size="sm" icon="plus" onClick=${() => upd({ prices: [...s.prices, { provider: 'anthropic', model: '', label: '', input: 0, output: 0, cached: 0 }] })}>행 추가</${Button}><${Button} size="sm" variant="ghost" icon="rotate-ccw" onClick=${resetPrices}>기본값으로</${Button}>`}
    >
      <div class="table-wrap"><table class="table table-compact">
        <thead><tr><th>공급자</th><th>모델 이름 (API)</th><th>입력</th><th>출력</th><th>캐시 입력</th><th></th></tr></thead>
        <tbody>
          ${s.prices.map(
            (r, i) => html`<tr>
              <td><${Select} size="sm" value=${r.provider} onChange=${(e) => updPrice(i, { provider: e.target.value })} options=${providerKeys} /></td>
              <td><${Input} size="sm" placeholder="정확한 모델 ID" value=${r.model} onInput=${(e) => updPrice(i, { model: e.target.value })} /></td>
              <td><${Input} size="sm" type="number" placeholder="예: 1.00" step="0.01" min="0" value=${r.input} onInput=${(e) => updPrice(i, { input: e.target.value })} style=${{ width: '90px' }} /></td>
              <td><${Input} size="sm" type="number" placeholder="예: 4.00" step="0.01" min="0" value=${r.output} onInput=${(e) => updPrice(i, { output: e.target.value })} style=${{ width: '90px' }} /></td>
              <td><${Input} size="sm" type="number" placeholder="예: 0.100" step="0.001" min="0" value=${r.cached} onInput=${(e) => updPrice(i, { cached: e.target.value })} style=${{ width: '90px' }} /></td>
              <td class="actions"><${Button} size="sm" variant="ghost" icon="trash-2" aria-label="행 삭제" onClick=${() => upd({ prices: s.prices.filter((_, j) => j !== i) })} /></td>
            </tr>`
          )}
        </tbody>
      </table></div>
    </${Card}>

    <div class="row end" style=${{ position: 'sticky', bottom: '12px' }}>
      <${Button} variant="primary" size="lg" icon="save" loading=${busy} onClick=${save}>AI 설정 저장</${Button}>
    </div>
  </div>`;
}

// =============== AI 사용량 ===============
const STATUS_LABEL = { ok: ['성공', 'green'], error: ['오류', 'red'], blocked_pii: ['개인정보 차단', 'amber'], blocked_budget: ['예산 차단', 'red'], demo: ['데모', 'gray'] };
const usageCost = (row) => row.costKrw == null || row.priced === false
  ? `미산정${row.knownCostKrw != null ? ` · 확인된 소계 ${fmtMoney(row.knownCostKrw)} · 미산정 ${row.unpricedCalls}회` : ''}`
  : fmtMoney(row.costKrw);

function DayBars({ days, month }) {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(y, m, 0).getDate();
  const map = Object.fromEntries(days.map((d) => [d.day, d]));
  const all = Array.from({ length: n }, (_, i) => {
    const day = `${month}-${String(i + 1).padStart(2, '0')}`;
    return map[day] || { day, calls: 0, costKrw: 0 };
  });
  const max = Math.max(1, ...all.map((d) => d.calls));
  return html`<div style=${{ display: 'flex', alignItems: 'flex-end', gap: '3px', height: '120px', padding: '8px 0' }} role="img" aria-label="일별 AI 호출 수 막대그래프">
    ${all.map(
      (d) => html`<div title=${`${d.day}: ${d.calls}회, ${usageCost(d)}`} style=${{ flex: 1, minWidth: '4px', height: `${Math.max(2, (d.calls / max) * 100)}%`, background: d.calls ? 'var(--accent)' : 'var(--surface-active)', borderRadius: '3px 3px 0 0', opacity: d.calls ? 0.85 : 1 }}></div>`
    )}
  </div>
  <div class="row between small muted"><span>1일</span><span>${n}일</span></div>`;
}

function UsageTab({ route }) {
  const month = route.query.month || todayStr().slice(0, 7);
  const { data, loading, error, reload } = useApi(`/admin/usage?month=${month}`);
  if (error) return html`<${ErrorState} error=${error} onRetry=${reload} />`;
  if (loading && !data) return html`<${Loading} />`;
  const t = data.total;
  const b = data.budget;
  return html`<div class="stack lg">
    <div class="row wrap">
      <${Input} type="month" value=${month} onInput=${(e) => e.target.value && setQuery({ month: e.target.value })} style=${{ width: '180px' }} aria-label="월 선택" />
      <span class="hint">조회 월 형식: YYYY-MM (예: 2026-10)</span>
      <span class="muted small">원 단위 비용은 설정한 환율로 계산한 예상값입니다. 실제 청구액은 각 회사 사이트에서 확인하세요.</span>
    </div>
    <div class="stats">
      <${Stat} label="예상 비용" icon="wallet" value=${t.costKrw == null ? '미산정' : fmtNumber(Math.round(t.costKrw))} unit=${t.costKrw == null ? '' : '원'} hint=${t.costUsd == null
        ? html`<span class="ai-disclosure ai-cost-disclosure" data-ai-cost="usage-total">확인된 소계 ${fmtMoney(t.knownCostKrw)} · $${t.knownCostUsd.toFixed(3)} · <span class="ai-phrase">미산정 ${t.unpricedCalls}회</span></span>`
        : `$${t.costUsd.toFixed(3)}${b.limitKrw && b.ratio != null && month === todayStr().slice(0, 7) ? ` · 예산의 ${Math.round(b.ratio * 100)}%` : ''}`} color=${b.over ? 'danger' : b.warn ? 'warning' : ''} />
      <${Stat} label="AI 호출" icon="sparkles" value=${fmtNumber(t.calls)} unit="회" hint=${`성공 ${t.ok} · 데모 ${t.demo} · 오류 ${t.errors}`} />
      <${Stat} label="사용 토큰" icon="activity" value=${fmtNumber(t.inputTokens + t.outputTokens)} hint=${`입력 ${fmtNumber(t.inputTokens)} · 출력 ${fmtNumber(t.outputTokens)}`} />
      <${Stat} label="개인정보 차단" icon="shield-check" value=${fmtNumber(t.blockedPii)} unit="회" hint=${`예산 차단 ${t.blockedBudget}회`} />
    </div>
    ${b.limitKrw && month === todayStr().slice(0, 7)
      ? html`<${Card} title="이번 달 예산">
          <div class="row between small"><span class=${b.usedKrw == null ? 'ai-disclosure ai-cost-disclosure' : undefined} data-ai-cost=${b.usedKrw == null ? 'usage-budget' : undefined}>${b.usedKrw == null ? html`미산정 · 확인된 소계 ${fmtMoney(b.knownUsedKrw)} · <span class="ai-phrase">미산정 ${b.unpricedCalls}회</span>` : `${fmtMoney(b.usedKrw)} 사용`}</span><span class="muted">예산 ${fmtMoney(b.limitKrw)}</span></div>
          ${b.ratio == null ? html`<p class="ai-disclosure ai-admin-disclosure warning-text mt-2" data-ai-admin-disclosure="budget-uncertainty" data-ai-cost="usage-budget-uncertainty">총비용이 미산정이므로 <span class="ai-phrase">예산 이내인지 확인할 수 없습니다.</span>${b.over ? html` <span class="ai-phrase">확인된 소계만으로도 예산을 넘었습니다.</span>` : null}</p>` : html`<div class="mt-2"><div class=${cx('progress', b.over ? 'red' : b.warn ? 'amber' : 'green')}><span style=${{ width: Math.min(100, b.ratio * 100) + '%' }}></span></div></div>`}
        </${Card}>`
      : null}
    <${Card} title="일별 호출 수"><${DayBars} days=${data.byDay} month=${month} /></${Card}>
    <div class="grid grid-2">
      <${Card} title="기능별" flush>
        <${DataTable} rows=${data.byFeature} rowKey="feature" empty=${{ title: '이 달 사용 기록이 없습니다' }} columns=${[
          { key: 'label', label: '기능' },
          { key: 'calls', label: '호출', align: 'right', render: (r) => fmtNumber(r.calls) },
          { key: 'tokens', label: '토큰', align: 'right', render: (r) => fmtNumber(r.tokens) },
          { key: 'costKrw', label: '비용', align: 'right', render: (r) => html`<span class=${r.costKrw == null || r.priced === false ? 'ai-disclosure ai-cost-disclosure' : undefined} data-ai-cost=${r.costKrw == null || r.priced === false ? 'feature' : undefined}>${usageCost(r)}</span>` },
        ]} />
      </${Card}>
      <${Card} title="사용자별" flush>
        <${DataTable} rows=${data.byUser} rowKey="user" empty=${{ title: '이 달 사용 기록이 없습니다' }} columns=${[
          { key: 'user', label: '사용자' },
          { key: 'calls', label: '호출', align: 'right', render: (r) => fmtNumber(r.calls) },
          { key: 'costKrw', label: '비용', align: 'right', render: (r) => html`<span class=${r.costKrw == null || r.priced === false ? 'ai-disclosure ai-cost-disclosure' : undefined} data-ai-cost=${r.costKrw == null || r.priced === false ? 'user' : undefined}>${usageCost(r)}</span>` },
        ]} />
      </${Card}>
    </div>
    <${Card} title="최근 호출 50건" sub="글 내용은 저장하지 않고, 기능·토큰·비용만 기록합니다." flush>
      <${DataTable} rows=${data.recent} rowKey="at" compact empty=${{ title: '기록이 없습니다' }} columns=${[
        { key: 'at', label: '시각', render: (r) => html`<span class="num small">${fmtDateTime(r.at)}</span>` },
        { key: 'user', label: '사용자' },
        { key: 'feature', label: '기능' },
        { key: 'model', label: '모델', render: (r) => html`<span class="small muted">${r.model || '-'}</span>` },
        { key: 'tokens', label: '토큰(입/출)', align: 'right', render: (r) => html`<span class="num small">${fmtNumber(r.inputTokens)} / ${fmtNumber(r.outputTokens)}</span>` },
        { key: 'costKrw', label: '비용', align: 'right', render: (r) => html`<span class=${cx('num', (r.costKrw == null || r.priced === false) && 'ai-disclosure ai-cost-disclosure')} data-ai-cost=${r.costKrw == null || r.priced === false ? 'recent' : undefined} style=${{ whiteSpace: 'nowrap' }}>${usageCost(r)}</span>` },
        { key: 'status', label: '결과', render: (r) => html`<${Badge} color=${(STATUS_LABEL[r.status] || [])[1]} title=${r.error || r.piiTypes || ''}>${(STATUS_LABEL[r.status] || [r.status])[0]}</${Badge}>` },
      ]} />
    </${Card}>
  </div>`;
}

// =============== 백업·복원 ===============
function BackupTab() {
  const { data, loading, error, reload } = useApi('/admin/backups');
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState(null);
  const [legacyConfirmation, setLegacyConfirmation] = useState('');
  useEffect(() => {
    if (data) setSettings(data.settings);
  }, [data]);

  const backupNow = async () => {
    setBusy(true);
    try {
      const b = await api.post('/admin/backups');
      toast.success(`백업했습니다: ${b.name}`);
      reload();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const performRestore = async (request) => {
    try {
      try {
        await request(false);
      } catch (e) {
        if (!e.data?.migrationConfirmationRequired) throw e;
        const ok = await confirmDialog({
          title: '옛 백업을 현재 DB 구조로 이전할까요?',
          message: '이 백업은 옛 DB 구조입니다. 복원하려면 현재 프로그램 구조로 이전해야 합니다.\n취소하면 지금 자료는 바뀌지 않습니다. 이전 또는 복원에 실패하면 원본 DB로 돌아갑니다.\n성공하면 모든 로그인 상태와 AI 연결 시험이 초기화됩니다.',
          danger: true,
          confirmText: '이전 후 복원',
          typeToConfirm: '이전',
        });
        if (!ok) return;
        await request(true);
      }
      location.reload();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const restore = async (b) => {
    const ok = await confirmDialog({
      title: '이 백업으로 복원할까요?',
      message: `${fmtDateTime(b.createdAt)} (${b.reasonLabel}) 상태로 모든 데이터를 되돌립니다.\n지금 상태는 "복원 전" 백업으로 자동 저장되므로 다시 되돌릴 수 있습니다.\n성공하면 모든 사용자가 다시 로그인해야 합니다.`,
      danger: true,
      confirmText: '복원',
      typeToConfirm: '복원',
    });
    if (!ok) return;
    await performRestore((migrateOlder) =>
      api.post(`/admin/backups/${encodeURIComponent(b.name)}/restore`, { legacyConfirmation, migrateOlder }));
  };
  const uploadRestore = async (file) => {
    if (!file) return;
    const ok = await confirmDialog({
      title: `"${file.name}" 파일로 복원할까요?`,
      message: '이 병원의 백업 파일로 모든 데이터를 바꿉니다. 지금 상태는 "복원 전" 백업으로 저장됩니다.\n성공하면 모든 사용자가 다시 로그인해야 합니다. API 키는 서버 PC의 별도 열쇠로 암호화됩니다. 복원 뒤 키 상태를 확인하고 읽을 수 없으면 다시 입력하세요.',
      danger: true,
      confirmText: '복원',
      typeToConfirm: '복원',
    });
    if (!ok) return;
    await performRestore((migrateOlder) =>
      api.upload(`/admin/backups/upload?legacyConfirmation=${encodeURIComponent(legacyConfirmation)}&migrateOlder=${migrateOlder}`, file));
  };
  const saveSettings = async () => {
    try {
      await api.put('/admin/backups/settings', { keep: Number(settings.keep), hour: Number(settings.hour), minute: Number(settings.minute) });
      toast.success('백업 설정을 저장했습니다.');
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (error) return html`<${ErrorState} error=${error} onRetry=${reload} />`;
  if (loading && !data) return html`<${Loading} />`;
  return html`<div class="stack lg">
    <${Callout} kind="info" title="백업 = 파일 하나">
      백업 파일은 서버 PC의 <code>${data.dir}</code> 폴더에 쌓입니다. PC 고장에 대비해 <strong>일주일에 한 번은 USB나 다른 PC로 복사</strong>해 두세요. (아래 목록에서 [내려받기])
      <p class="mt-2">이 파일은 DB 백업입니다. 다른 PC로 병원 전체를 옮기는 작업은 별도 열쇠 파일과 설치 설정도 함께 보존해야 합니다. 복원 성공 후에는 다시 로그인하고 검색·첨부·AI 키 상태를 확인하세요.</p>
    </${Callout}>
    <${Card} title="이 병원의 백업만 복원">
      <p>병원 식별자: <code style=${{ overflowWrap: 'anywhere' }}>${data.instanceId}</code></p>
      <p class="small muted">병원 이름을 바꿔도 이 식별자는 유지됩니다. 다른 병원의 백업은 복원할 수 없습니다.</p>
      <${Field} label="식별자 없는 옛 백업의 출처 확인" hint="옛 백업이 이 병원 자료임을 직접 확인한 경우에만 위 식별자를 입력하세요. 보통은 비워 둡니다.">
        <${Input} value=${legacyConfirmation} placeholder="화면에 안내된 확인 문구를 입력" onInput=${(e) => setLegacyConfirmation(e.target.value)} autoComplete="off" />
      </${Field}>
    </${Card}>
    <${Card} title="자동 백업 설정" footer=${html`<${Button} variant="primary" onClick=${saveSettings}>저장</${Button}>`}>
      ${settings
        ? html`<div class="row wrap">
            <span>매일</span>
            <${Input} type="number" placeholder="예: 12" min="0" max="23" value=${settings.hour} onInput=${(e) => setSettings({ ...settings, hour: e.target.value })} style=${{ width: '80px' }} aria-label="시" /><span>시</span>
            <${Input} type="number" placeholder="예: 30" min="0" max="59" value=${settings.minute} onInput=${(e) => setSettings({ ...settings, minute: e.target.value })} style=${{ width: '80px' }} aria-label="분" /><span>분 이후 하루 한 번,</span>
            <${Input} type="number" placeholder="예: 30" min="3" max="365" value=${settings.keep} onInput=${(e) => setSettings({ ...settings, keep: e.target.value })} style=${{ width: '80px' }} aria-label="보관 개수" /><span>개 보관</span>
          </div>
          <p class="small muted mt-2">서버 PC가 켜져 있는 동안 정해진 시각이 지나면 자동으로 백업합니다. PC를 늦게 켜도 켜진 뒤에 백업합니다.</p>`
        : null}
    </${Card}>
    <${Card}
      title="백업 목록"
      sub=${`${data.backups.length}개`}
      flush
      actions=${html`
        <label class="btn btn-sm"><${Icon} name="upload" size=${14} />파일로 복원<input type="file" accept=".db" class="sr-only" onChange=${(e) => {
          uploadRestore(e.target.files[0]);
          e.target.value = '';
        }} /></label>
        <span class="hint">이 병원의 SQLite 백업 파일(.db) 선택</span>
        <${Button} size="sm" variant="primary" icon="database" loading=${busy} onClick=${backupNow}>지금 백업</${Button}>
      `}
    >
      <${DataTable}
        rows=${data.backups}
        rowKey="name"
        empty=${{ icon: 'database', title: '아직 백업이 없습니다', desc: '[지금 백업]을 누르거나 자동 백업 시각을 기다리세요.' }}
        columns=${[
          { key: 'createdAt', label: '만든 시각', render: (b) => html`<span class="num">${fmtDateTime(b.createdAt)}</span>` },
          { key: 'reasonLabel', label: '종류', render: (b) => html`<${Badge} color=${b.reason === 'auto' ? 'blue' : b.reason === 'prerestore' ? 'amber' : 'gray'}>${b.reasonLabel}</${Badge}>` },
          { key: 'size', label: '크기', align: 'right', render: (b) => fmtBytes(b.size) },
          { key: 'name', label: '파일 이름', render: (b) => html`<span class="small muted num">${b.name}</span>` },
          {
            key: 'a',
            label: '',
            class: 'actions',
            render: (b) => html`<div class="row end">
              <${Button} size="sm" icon="download" onClick=${() => api.download(`/admin/backups/${encodeURIComponent(b.name)}/download`, b.name).catch((e) => toast.error(e.message))}>내려받기</${Button}>
              <${Button} size="sm" variant="danger" icon="rotate-ccw" onClick=${() => restore(b)}>복원</${Button}>
            </div>`,
          },
        ]}
      />
    </${Card}>
  </div>`;
}

// =============== 활동 기록 ===============
const ACTION_LABEL = {
  login: '로그인', logout: '로그아웃', login_fail: '로그인 실패', create: '추가', update: '수정', delete: '삭제', setup: '첫 설정',
  backup: '백업', restore: '복원', reset: '초기화', seed: '데모 데이터', export: '내보내기', import: '가져오기', download: '내려받기',
  password_change: '비밀번호 변경', reset_password: '비밀번호 초기화', unlock: '잠금 해제', ai_test: 'AI 연결 테스트', approve: '승인', reject: '반려',
};

function AuditTab({ route }) {
  const q = route.query;
  const [search, setSearch] = useState(q.q || '');
  const params = { q: q.q, from: q.from, to: q.to, action: q.action, page: q.page };
  const { data, loading, error, reload } = useApi(`/admin/audit${toQuery(params)}`);
  useEffect(() => {
    const t = setTimeout(() => (q.q || '') !== search && setQuery({ q: search, page: '' }), 300);
    return () => clearTimeout(t);
  }, [search]);
  return html`<${Card}
    title="활동 기록"
    sub="누가 언제 무엇을 했는지 자동으로 남습니다."
    flush
    actions=${html`<${Button} size="sm" icon="download" onClick=${() => api.download(`/admin/audit.csv${toQuery({ q: q.q, from: q.from, to: q.to, action: q.action })}`, 'audit.csv').catch((e) => toast.error(e.message))}>CSV 내보내기</${Button}>`}
  >
    <div class="row wrap" style=${{ padding: '12px 18px', borderBottom: '1px solid var(--border)' }}>
      <${Input} type="search" value=${search} onInput=${(e) => setSearch(e.target.value)} placeholder="내용·사용자 검색" style=${{ maxWidth: '240px' }} aria-label="검색" />
      <${Select} value=${q.action || ''} onChange=${(e) => setQuery({ action: e.target.value, page: '' })} placeholder="모든 동작" options=${(data?.actions || []).map((a) => ({ value: a, label: ACTION_LABEL[a] || a }))} style=${{ width: '150px' }} aria-label="동작" />
      <${Input} type="date" value=${q.from || ''} onInput=${(e) => setQuery({ from: e.target.value, page: '' })} style=${{ width: '160px' }} aria-label="시작일" />
      <span class="muted">~</span>
      <${Input} type="date" value=${q.to || ''} onInput=${(e) => setQuery({ to: e.target.value, page: '' })} style=${{ width: '160px' }} aria-label="종료일" />
      <span class="hint">시작일·종료일 형식: YYYY-MM-DD (예: 2026-10-19)</span>
    </div>
    <${DataTable}
      rows=${data?.rows}
      loading=${loading}
      error=${error}
      onRetry=${reload}
      compact
      empty=${{ icon: 'history', title: '기록이 없습니다' }}
      columns=${[
        { key: 'at', label: '시각', render: (r) => html`<span class="num small nowrap">${fmtDateTime(r.at)}</span>` },
        { key: 'user_name', label: '사용자', render: (r) => r.user_name || '-' },
        { key: 'action', label: '동작', render: (r) => html`<${Badge} color=${r.action === 'delete' || r.action === 'login_fail' || r.action === 'reset' ? 'red' : r.action === 'create' ? 'green' : 'gray'}>${ACTION_LABEL[r.action] || r.action}</${Badge}>` },
        { key: 'summary', label: '내용' },
        { key: 'ip', label: 'IP', render: (r) => html`<span class="small muted num">${r.ip || ''}</span>` },
      ]}
    />
    ${data ? html`<${Pagination} page=${data.page} size=${data.size} total=${data.total} onChange=${(p) => setQuery({ page: p })} />` : null}
  </${Card}>`;
}

// =============== 시스템·초기화 ===============
function SystemTab() {
  const { data, loading, error, reload } = useApi('/admin/system');
  const sec = useApi('/admin/security');
  const [secVals, setSecVals] = useState(null);
  useEffect(() => sec.data && setSecVals(sec.data), [sec.data]);

  const reset = async () => {
    const ok = await confirmDialog({
      title: '업무 데이터를 모두 지울까요?',
      message: '공지, 체크리스트, 재고, 거래처, 문서, 근무표, 연차, 장비, 멸균 기록, 지출, AI 도우미 문서 등 모든 업무 데이터와 데모 직원을 지웁니다.\n로그인 계정, 병원 정보, AI 설정·키, 활동 기록은 남습니다.\n지우기 직전 상태는 자동으로 백업됩니다.',
      danger: true,
      confirmText: '모두 지우기',
      typeToConfirm: '초기화',
    });
    if (!ok) return;
    try {
      const r = await api.post('/admin/reset', { confirm: '초기화' });
      toast.success(`초기화했습니다. (지우기 전 백업: ${r.backup})`);
      reload();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const seed = async () => {
    if (!(await confirmDialog({ title: '데모 예시 데이터를 넣을까요?', message: '지금 업무 데이터를 비우고(직전 상태는 자동 백업) 가상의 직원과 예시 데이터를 넣습니다. 실제 사용 중이라면 넣지 마세요.' }))) return;
    try {
      await api.post('/admin/seed-demo');
      toast.success('데모 데이터를 넣었습니다.');
      reload();
    } catch (e) {
      toast.error(e.message);
    }
  };
  const saveSec = async () => {
    try {
      await api.put('/admin/security', { idleMinutes: Number(secVals.idleMinutes), absoluteHours: Number(secVals.absoluteHours) });
      toast.success('저장했습니다.');
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (error) return html`<${ErrorState} error=${error} onRetry=${reload} />`;
  if (loading && !data) return html`<${Loading} />`;
  return html`<div class="stack lg">
    <${Card} title="직원 PC·태블릿 접속 주소" icon="monitor">
      <div class="stack sm">
        ${data.addresses.length
          ? data.addresses.map((a) => html`<div class="row"><code class="num" style=${{ fontSize: '15px' }}>${a}</code></div>`)
          : html`<p class="muted">네트워크 주소를 찾지 못했습니다. 서버 PC가 공유기에 연결되어 있는지 확인하세요.</p>`}
        <p class="small muted">같은 와이파이(공유기)에 연결된 기기의 브라우저 주소창에 위 주소를 입력하세요. 북마크(즐겨찾기)해 두면 편합니다.</p>
        ${data.allowExternal ? html`<${Callout} kind="danger">외부 접속 허용이 켜져 있습니다. 원내 전용으로 쓰려면 config.json 의 allowExternal 을 false로 바꾸세요.</${Callout}>` : html`<${Callout} kind="success">원내 네트워크에서만 접속할 수 있게 설정되어 있습니다.</${Callout}>`}
      </div>
    </${Card}>
    <${Card} title="자동 로그아웃" footer=${html`<${Button} variant="primary" onClick=${saveSec}>저장</${Button}>`}>
      ${secVals
        ? html`<div class="row wrap">
            <span>사용하지 않은 지</span><${Input} type="number" placeholder="예: 480" min="10" max="1440" value=${secVals.idleMinutes} onInput=${(e) => setSecVals({ ...secVals, idleMinutes: e.target.value })} style=${{ width: '90px' }} aria-label="분" /><span>분이 지나면 로그아웃,</span>
            <span>로그인 후 최대</span><${Input} type="number" placeholder="예: 16" min="1" max="72" value=${secVals.absoluteHours} onInput=${(e) => setSecVals({ ...secVals, absoluteHours: e.target.value })} style=${{ width: '80px' }} aria-label="시간" /><span>시간 유지</span>
          </div>`
        : html`<${Loading} />`}
    </${Card}>
    <${Card} title="시스템 정보">
      <div class="form-grid">
        <div><div class="label">버전</div><div class="mt-1">원내 업무 도우미 ${data.version} · Node.js ${data.node}</div></div>
        <div><div class="label">데이터 파일</div><div class="mt-1 small num">${data.dbFile} (${fmtBytes(data.dbSize)})</div></div>
        <div><div class="label">사용자 / 활동 기록 / AI 호출</div><div class="mt-1">${fmtNumber(data.counts.users)}명 / ${fmtNumber(data.counts.auditLogs)}건 / ${fmtNumber(data.counts.aiCalls)}회</div></div>
        <div><div class="label">서버 켜진 시간</div><div class="mt-1">${Math.floor(data.uptimeSec / 3600)}시간 ${Math.floor((data.uptimeSec % 3600) / 60)}분</div></div>
      </div>
    </${Card}>
    <${Card} title="데모 데이터 초기화" icon="triangle-alert">
      <div class="stack">
        <p>${data.hasDemoData ? html`지금 <strong>데모(가상) 데이터</strong>가 들어 있습니다. 실제로 쓰기 전에 지워 주세요.` : '실제 사용을 시작했다면 이 버튼은 누르지 마세요.'}</p>
        <div class="row wrap">
          <${Button} variant="danger-solid" icon="trash-2" onClick=${reset}>업무 데이터 모두 지우기</${Button}>
          ${!data.hasDemoData ? html`<${Button} variant="ghost" onClick=${seed}>데모 데이터 다시 넣기</${Button}>` : null}
        </div>
      </div>
    </${Card}>
    <${Callout} kind="info">이 서비스는 업무 보조 도구이며 법률 자문을 대신하지 않습니다. 개인정보보호법·의료법(의료광고 등) 관련 판단은 전문가와 상의하세요.</${Callout}>
  </div>`;
}

export default function AdminPage({ route }) {
  const tabs = TABS.filter((t) => can(t.role));
  if (TABS.some((t) => t.value === route.parts[1] && !can(t.role))) {
    return html`<${EmptyState} icon="lock" title="이 화면을 볼 권한이 없습니다" desc="원장님이나 실장님께 권한을 요청해 주세요." />`;
  }
  const tab = route.parts[1] && tabs.some((t) => t.value === route.parts[1]) ? route.parts[1] : tabs[0].value;
  const Comp = { clinic: ClinicTab, profile: ProfileTab, users: UsersTab, ai: AiTab, usage: UsageTab, backup: BackupTab, audit: AuditTab, system: SystemTab }[tab];
  return html`
    <${PageHeader} title="관리" desc=${can('admin') ? '사용자, AI, 백업 등 서비스 전체 설정' : 'AI 사용량과 비용을 확인합니다.'} />
    <${Tabs} items=${tabs} value=${tab} onChange=${(t) => navigate(`#/admin/${t}`)} />
    <${Comp} route=${route} key=${tab} />
  `;
}
