/*
 * 이 파일이 하는 일: 교육 이수 안에서 법정 의무교육 증빙 카드를 만들고 본인 수료증을 제출합니다.
 * 카드 대상은 대표원장·실장이 직접 지정하며, 파일은 본인·대표원장·실장만 내려받습니다.
 */
import { html, useState } from '../lib.js';
import { api, readFileAsBase64 } from '../api.js';
import { can, toast, session } from '../store.js';
import {
  Card, Button, Badge, Modal, Field, Input, Textarea, Select, Checkbox,
  useApi, Loading, ErrorState, EmptyState,
} from '../ui/index.js';

function CardEditor({ item, staff, suggestions, onClose, onSaved }) {
  const [name, setName] = useState(item?.name || '');
  const [dueDate, setDueDate] = useState(item?.dueDate || '');
  const [instructions, setInstructions] = useState(item?.instructions || '');
  const [userIds, setUserIds] = useState(item?.targets.filter((s) => s.active).map((s) => s.userId) || []);
  const [busy, setBusy] = useState(false);
  const toggle = (id, on) => setUserIds((ids) => on ? [...ids, id] : ids.filter((x) => x !== id));
  const save = async (event) => {
    event.preventDefault();
    if (!userIds.length) return toast.warn('대상 직원을 한 명 이상 골라 주세요.');
    setBusy(true);
    try {
      const body = { name, dueDate, instructions, userIds };
      if (item) await api.put(`/hr/evidence/${item.id}`, body);
      else await api.post('/hr/evidence', body);
      toast.success('증빙 카드를 저장했습니다.');
      onSaved();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<${Modal} open title=${item ? '증빙 카드 수정' : '증빙 카드 만들기'} size="lg" onClose=${onClose} busy=${busy}>
    <form class="stack" onSubmit=${save}>
      <${Field} label="자주 쓰는 법정 의무교육" hint="이름 제안입니다. 우리 병원의 교육 대상과 제출 필요 여부는 직접 확인해 주세요.">
        <${Select} value="" placeholder="직접 입력하거나 이름을 골라 주세요" options=${suggestions}
          onChange=${(event) => { if (event.target.value) setName(event.target.value); }} />
      </${Field}>
      <${Field} label="교육명" required>
        <${Input} name="evidenceName" required maxlength="100" value=${name} onInput=${(event) => setName(event.target.value)} />
      </${Field}>
      <${Field} label="제출 기한" required>
        <${Input} name="evidenceDueDate" type="date" required value=${dueDate} onInput=${(event) => setDueDate(event.target.value)} />
      </${Field}>
      <${Field} label="교육 안내">
        <${Textarea} name="evidenceInstructions" maxlength="2000" value=${instructions}
          placeholder="교육을 듣는 곳, 수료증 받는 방법 등을 적어 주세요." onInput=${(event) => setInstructions(event.target.value)} />
      </${Field}>
      <fieldset class="stack">
        <legend class="label">대상 직원</legend>
        ${staff.map((person) => html`<${Checkbox} key=${person.id} label=${`${person.name} · ${person.jobTitle || '직종 미입력'}`}
          checked=${userIds.includes(person.id)} onChange=${(on) => toggle(person.id, on)} />`)}
      </fieldset>
      ${item ? html`<p class="small muted">대상에서 빼도 제출 내용과 수료증은 보관됩니다. 다시 추가하면 기존 기록이 이어집니다.</p>` : null}
      <div class="row wrap">
        <${Button} onClick=${onClose} disabled=${busy}>취소</${Button}>
        <${Button} type="submit" variant="primary" loading=${busy}>카드 저장</${Button}>
      </div>
    </form>
  </${Modal}>`;
}

function MySubmission({ card, target, reload }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const complete = async (completed) => {
    setBusy(true);
    try {
      await api.patch(`/hr/evidence/${card.id}/submission`, { completed });
      toast.success('교육 완료 표시를 저장했습니다.');
      reload();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  const upload = async () => {
    if (!file || busy) return;
    if (file.size > 20 * 1024 * 1024) return toast.warn('수료증은 20MB 이하로 올려 주세요.');
    setBusy(true);
    try {
      const data = await readFileAsBase64(file);
      await api.post(`/hr/evidence/${card.id}/file`, { name: file.name, mime: file.type, data });
      setFile(null);
      toast.success('수료증을 등록했습니다.');
      reload();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="stack">
    <${Checkbox} label="교육 완료" checked=${target.completed} disabled=${busy} onChange=${complete} />
    <${Field} label="수료증 파일" hint="PDF·JPG·PNG, 최대 20MB. 다시 등록하면 이전 파일을 바꿉니다.">
      <${Input} type="file" accept=".pdf,.jpg,.jpeg,.png" disabled=${busy}
        onChange=${(event) => setFile(event.target.files[0] || null)} />
    </${Field}>
    <div><${Button} icon="upload" disabled=${!file || busy} loading=${busy} onClick=${upload}>수료증 등록</${Button}></div>
  </div>`;
}

export default function EvidenceTab() {
  const manager = can('manager');
  const { data, error, reload } = useApi('/hr/evidence');
  const [editing, setEditing] = useState(null);
  const [userId, setUserId] = useState('');
  const [cardId, setCardId] = useState('');
  const download = async (url) => {
    try {
      await api.download(url);
    } catch (failure) {
      toast.error(failure.message);
    }
  };
  if (error && !data) return html`<${Card}><${ErrorState} error=${error} onRetry=${reload} /></${Card}>`;
  if (!data) return html`<${Card}><${Loading} rows=${4} /></${Card}>`;
  const rows = data.rows.filter((card) => (!cardId || card.id === Number(cardId)) &&
    (!userId || card.targets.some((target) => target.userId === Number(userId))));
  return html`<section class="stack" aria-label="증빙 서류 제출">
    <div class="row between wrap">
      <p class="muted">${manager ? '법정 의무교육의 제출 대상과 수료증을 모아 봅니다.' : '내가 대상인 교육만 보입니다. 교육 완료 표시와 수료증을 각각 등록해 주세요.'}</p>
      ${manager ? html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>증빙 카드 만들기</${Button}>` : null}
    </div>
    ${manager ? html`<${Card}>
      <div class="hr-form-row two">
        <${Field} label="교육별 모아보기"><${Select} aria-label="교육별 모아보기" value=${cardId} placeholder="전체 교육"
          options=${data.rows.map((card) => ({ value: card.id, label: card.name }))} onChange=${(event) => setCardId(event.target.value)} /></${Field}>
        <${Field} label="직원별 모아보기"><${Select} aria-label="직원별 모아보기" value=${userId} placeholder="전체 직원"
          options=${data.staff.map((person) => ({ value: person.id, label: person.name }))} onChange=${(event) => setUserId(event.target.value)} /></${Field}>
      </div>
      <p class="small muted">교육이나 직원을 선택하면 제출 현황표와 수료증을 압축 파일로 받을 수 있습니다.</p>
      <${Button} icon="download" disabled=${!cardId && !userId}
        onClick=${() => download(`/hr/evidence/export?cardId=${cardId}&userId=${userId}`)}>선택한 증빙 모아받기</${Button}>
    </${Card}>` : null}
    ${!rows.length ? html`<${EmptyState} icon="graduation-cap" title="표시할 증빙 카드가 없습니다"
      desc=${manager ? '카드를 만들고 대상 직원을 지정해 주세요.' : '대상 교육이 지정되면 이곳에 표시됩니다.'} />` : rows.map((card) => {
      const targets = card.targets.filter((target) => !userId || target.userId === Number(userId));
      const own = card.targets.find((target) => target.userId === session.user?.id && target.active);
      return html`<${Card} key=${card.id} title=${card.name} sub=${`제출 기한 ${card.dueDate}`}
        actions=${manager ? html`<${Button} size="sm" onClick=${() => setEditing(card)}>카드 수정</${Button}>` : null}>
        <div class="stack">
          ${card.instructions ? html`<p style=${{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>${card.instructions}</p>` : null}
          ${manager ? html`<div class="table-wrap"><table class="table"><thead><tr><th>직원</th><th>교육 완료</th><th>수료증</th></tr></thead>
            <tbody>${targets.map((target) => html`<tr key=${target.userId}>
              <td>${target.userName}<div class="small muted">${target.jobTitle}</div>
                ${!target.active ? html`<div class="small muted">대상에서 제외됨(보관)</div>` : null}</td>
              <td><${Badge} color=${target.completed ? 'green' : 'gray'}>${target.completed ? '완료' : '미완료'}</${Badge}></td>
              <td>${target.file ? html`<${Button} size="sm" icon="download" onClick=${() => download(`/hr/evidence/files/${target.file.id}`)}>${target.file.name}</${Button}>`
                : html`<span class="muted">미제출</span>`}</td>
            </tr>`)}</tbody></table></div>` : own?.file ? html`<div><${Button} icon="download"
                onClick=${() => download(`/hr/evidence/files/${own.file.id}`)}>${own.file.name}</${Button}></div>` : html`<p class="muted">수료증 미제출</p>`}
          ${own ? html`<${MySubmission} key=${`${card.id}-${own.file?.id || 0}`} card=${card} target=${own} reload=${reload} />` : null}
        </div>
      </${Card}>`;
    })}
    <p class="small muted">완료 표시는 직원의 신고이며 법정 요건 충족을 자동 판정하지 않습니다. 수료증은 본인·대표원장·실장만 열람할 수 있습니다.</p>
    ${editing ? html`<${CardEditor} item=${editing.id ? editing : null} staff=${data.staff} suggestions=${data.suggestions}
      onClose=${() => setEditing(null)} onSaved=${() => { setEditing(null); reload(); }} />` : null}
  </section>`;
}
