'use strict';

const byId = id => document.getElementById(id);
const serviceNames = {pentest: '모의해킹', staffing: 'IT 전문인력 파견'};
const when = new Intl.DateTimeFormat('ko-KR', {timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short'});
const selected = new URLSearchParams(location.search).get('service') === 'staffing' ? 'staffing' : 'pentest';
const form = byId('intake');
let draft = null;
let busy = false;
let ownerRevision = 0;
let nextCursor = null;
let isOwner = false;
let inboxBusy = false;

function displayTime(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : when.format(date) + ' KST';
}
function formMode(mode) {
  form.querySelector('input[name="service"][value="' + mode + '"]').checked = true;
  byId('service-hint').textContent = mode === 'staffing'
    ? '원하는 직무·기술, 인원, 투입 희망 시점과 기간을 알려 주세요.'
    : '점검할 서비스와 희망 일정, 범위를 적어 주세요. 실제 점검은 대상 소유자와 서면으로 범위를 합의한 뒤 시작합니다.';
  byId('notes').placeholder = mode === 'staffing'
    ? '예: 클라우드 운영 엔지니어 1명, 다음 분기부터 3개월'
    : '예: 운영 중인 쇼핑몰의 로그인과 주문 기능, 다음 달 중 점검 희망';
  byId('submit').textContent = serviceNames[mode] + ' 신청 접수';
}
form.querySelectorAll('input[name="service"]').forEach(input => {
  input.addEventListener('change', () => formMode(input.value));
});
function formPayload() {
  return {
    service: form.querySelector('input[name="service"]:checked').value,
    organization: byId('organization').value.trim(),
    email: byId('email').value.trim(),
    website: byId('website').value.trim(),
    notes: byId('notes').value.trim(),
    policyAccepted: byId('consent').checked,
    trap: byId('trap').value
  };
}
async function request(url, options) {
  const response = await fetch(url, {credentials: 'same-origin', cache: 'no-store', ...options});
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok || !body) throw Object.assign(new Error('request'), {status: response.status, code: body?.error});
  return body;
}
function failMessage(error) {
  if (error.status === 429) return '요청이 많습니다. 잠시 후 작성한 내용으로 다시 시도해 주세요.';
  if (error.status === 400 || error.status === 422) return '입력값을 확인해 주세요. 회사·기관명, 회신 이메일과 정보 처리 동의가 필요합니다.';
  if (error.status === 409) return '기존 요청과 내용이 달라 접수 여부를 확인하지 못했습니다. 작성한 내용을 확인한 후 담당자에게 문의해 주세요.';
  return '접수 결과를 확인하지 못했습니다. 같은 내용으로 다시 시도하거나 아래 연락처로 문의해 주세요.';
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !form.reportValidity()) return;
  const data = formPayload();
  if (!data.organization) {
    byId('form-status').textContent = '회사·기관명을 입력해 주세요.';
    byId('organization').focus();
    return;
  }
  busy = true;
  byId('fields').disabled = true;
  byId('form-status').textContent = '신청서를 접수하고 있습니다.';
  try {
    const fingerprint = JSON.stringify(data);
    if (draft?.fingerprint !== fingerprint) draft = {fingerprint, key: new Date().toISOString().slice(0,10).replaceAll('-','') + ':' + crypto.randomUUID()};
    const result = await request('/api/intake', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({...data, idempotencyKey: draft.key}),
      signal: AbortSignal.timeout(25000)
    });
    if (typeof result.receipt !== 'string' || !result.receipt.trim() || !displayTime(result.receivedAt)) throw new Error('invalid_receipt');
    byId('receipt-id').textContent = result.receipt;
    byId('receipt-time').textContent = displayTime(result.receivedAt);
    byId('receipt-mail').href = 'mailto:contact@aplusnet.net?subject=' + encodeURIComponent('[로켓보안] ' + serviceNames[data.service] + ' 접수 문의')
      + '&body=' + encodeURIComponent('접수번호 ' + result.receipt + '\n문의 내용: ');
    form.reset();
    draft = null;
    byId('form-status').textContent = '';
    form.hidden = true;
    byId('received').hidden = false;
    byId('receipt-heading').focus();
  } catch (error) {
    byId('form-status').textContent = failMessage(error);
  } finally {
    busy = false;
    byId('fields').disabled = false;
  }
});
byId('restart').addEventListener('click', () => {
  byId('received').hidden = true;
  byId('receipt-id').textContent = byId('receipt-time').textContent = '';
  byId('receipt-mail').href = 'mailto:contact@aplusnet.net';
  formMode(selected); form.hidden = false;
  form.querySelector(':checked').focus();
});

function wipeInbox() {
  ++ownerRevision; isOwner = false; nextCursor = null; inboxBusy = false;
  byId('owner-items').replaceChildren();
  byId('owner-more').hidden = byId('owner-load').hidden = byId('owner-login').hidden = true;
  byId('owner-load').disabled = byId('owner-more').disabled = false;
}
async function ownerStatus() {
  wipeInbox();
  const revision = ownerRevision;
  byId('owner-status').textContent = '운영자 권한을 확인하고 있습니다.';
  try {
    const info = await request('/api/intake?action=status');
    if (revision !== ownerRevision) return;
    isOwner = info.isOwner === true;
    byId('owner-load').hidden = !isOwner;
    byId('owner-login').hidden = isOwner || !info.googleReady;
    byId('owner-status').textContent = isOwner ? '운영자 계정으로 확인되었습니다.'
      : info.googleReady ? '지정된 운영자 계정으로 로그인하고 이 탭에서 권한 확인을 눌러 주세요.'
      : '운영자 로그인 연결을 준비 중입니다.';
  } catch {
    if (revision === ownerRevision) byId('owner-status').textContent = '권한을 확인하지 못했습니다. 다시 확인해 주세요.';
  }
}
function itemRow(item) {
  const row = document.createElement('li');
  const title = document.createElement('h3');
  title.textContent = (Object.hasOwn(serviceNames,item.service) ? serviceNames[item.service] : '서비스 신청') + ' · ' + (item.organization || '');
  row.append(title);
  const fields = document.createElement('dl');
  for (const [name, value] of [['접수번호',item.receipt],['접수시각',displayTime(item.receivedAt)],
    ['회신 이메일',item.email],['웹사이트',item.website],['요청 내용',item.notes]]) {
    if (!value) continue;
    const group = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name; dd.textContent = String(value);
    group.append(dt, dd); fields.append(group);
  }
  row.append(fields);
  return row;
}
async function loadInbox(append) {
  if (!isOwner || inboxBusy || (append && !nextCursor)) return;
  const revision = ownerRevision;
  inboxBusy = true;
  byId('owner-load').disabled = byId('owner-more').disabled = true;
  byId('owner-status').textContent = '접수 목록을 확인하고 있습니다.';
  try {
    const url = '/api/intake?action=list' + (append ? '&cursor=' + encodeURIComponent(nextCursor) : '');
    const page = await request(url);
    if (revision !== ownerRevision) return;
    if (!Array.isArray(page.items)) throw new Error('invalid_page');
    const rows = page.items.map(itemRow);
    if (append) byId('owner-items').append(...rows);
    else byId('owner-items').replaceChildren(...rows);
    nextCursor = typeof page.cursor === 'string' && page.hasMore ? page.cursor : null;
    byId('owner-more').hidden = !nextCursor;
    const count = byId('owner-items').childElementCount;
    byId('owner-status').textContent = count ? '표시한 신청 ' + count + '건' : '현재 보관 중인 신청이 없습니다.';
  } catch (error) {
    if (revision !== ownerRevision) return;
    if (error.status === 401 || error.status === 403) {
      wipeInbox(); byId('owner-status').textContent = '운영자 세션을 다시 확인해 주세요.';
    } else byId('owner-status').textContent = '목록을 불러오지 못했습니다. 다시 시도해 주세요.';
  } finally {
    if (revision === ownerRevision) {
      inboxBusy = false;
      byId('owner-load').disabled = byId('owner-more').disabled = false;
    }
  }
}
if (new URLSearchParams(location.search).get('view') === 'inbox') {
  document.title = '운영자 접수함 | 로켓보안';
  byId('page-heading').textContent = '운영자 접수함';
  byId('page-description').textContent = '지정된 운영자 계정으로 접수 현황을 확인하세요.';
  form.remove();
  byId('received').remove();
  byId('inbox').hidden = false;
  byId('owner-check').addEventListener('click', ownerStatus);
  byId('owner-load').addEventListener('click', () => loadInbox(false));
  byId('owner-more').addEventListener('click', () => loadInbox(true));
  window.addEventListener('pagehide', wipeInbox);
  window.addEventListener('pageshow', event => {
    if (event.persisted) ownerStatus();
  });
  ownerStatus();
} else {
  byId('inbox').remove();
  formMode(selected);
  form.hidden = false;
}
