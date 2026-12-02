/**
 * 로켓보안 신청 폼 · 소유자의 비공개 Apps Script 프로젝트에서 실행합니다.
 * 동봉한 appsscript.json을 새 프로젝트에 적용하거나 서비스(+)에서 Drive API v3를 추가하세요.
 * 함수 installRocketIntake를 실행하고 Google 권한을 승인하세요.
 * 실행 로그의 두 신청 링크를 고객에게 제공하고, 편집 주소는 운영자만 보관하세요.
 * 한 프로젝트를 계속 사용하세요. 응답은 폼의 '응답' 탭에서 확인합니다.
 * 응답을 시트에 연결하면 시트 사본은 이 스크립트의 삭제 범위 밖에 있습니다.
 * 공개된 결과 요약·협업 편집자 없이 운영하도록 설정합니다.
 */
const ROCKET_FORM_TITLE = '로켓보안 서비스 신청';
const ROCKET_SERVICES = ['모의해킹', 'IT 전문인력 파견'];
const ROCKET_RETENTION_DAYS = 30;

function installRocketIntake() {
  if (typeof Drive === 'undefined' || !Drive.Permissions || !Drive.Files) {
    throw new Error('프로젝트의 서비스(+)에서 Drive API v3를 먼저 추가하세요.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const form = rocketOpenOrCreate_(props);
    const file = Drive.Files.get(form.getId(), { fields: 'ownedByMe,trashed' });
    if (!file.ownedByMe || file.trashed) throw new Error('폼 소유자 계정에서 실행하세요. 휴지통도 확인하세요.');
    if (!form.supportsAdvancedResponderPermissions()) throw new Error('이 폼은 응답자 게시 권한 설정을 지원하지 않습니다.');
    form.setPublishingSummary(false).setAllowResponseEdits(false).setCollectEmail(false)
      .setLimitOneResponsePerUser(false).setShowLinkToRespondAgain(false);
    let choice;
    const itemId = props.getProperty('ROCKET_SERVICE_ITEM');
    if (itemId) {
      const item = form.getItemById(Number(itemId));
      if (!item || item.getType() !== FormApp.ItemType.MULTIPLE_CHOICE) throw new Error('폼에서 기존 서비스 선택 항목을 복원하세요.');
      choice = item.asMultipleChoiceItem();
    } else {
      choice = rocketBuildFields_(form);
      props.setProperty('ROCKET_SERVICE_ITEM', String(choice.getId()));
    }
    rocketRetentionTrigger_();
    rocketResponders_(form.getId());
    form.setPublished(true);
    if (!form.isPublished() || !form.isAcceptingResponses()) throw new Error('폼 편집 화면에서 게시 상태와 응답 접수 설정을 확인하세요.');
    const prefill = value => form.createResponse().withItemResponse(choice.createResponse(value)).toPrefilledUrl();
    const links = { pentest: prefill(ROCKET_SERVICES[0]), staffing: prefill(ROCKET_SERVICES[1]), edit: form.getEditUrl() };
    console.log('모의해킹 신청  ' + links.pentest + '\n인력파견 신청  ' + links.staffing + '\n운영자 편집  ' + links.edit);
    return links;
  } finally { lock.releaseLock(); }
}

function rocketOpenOrCreate_(props) {
  const id = props.getProperty('ROCKET_FORM_ID');
  if (id) return FormApp.openById(id);
  let pending = props.getProperty('ROCKET_PENDING_TITLE');
  let form;
  if (pending) {
    // Recover if creation succeeded but storing its ID was interrupted.
    if (!/^로켓보안 설치 중 [a-f0-9-]{36}$/i.test(pending)) throw new Error('설치 상태를 확인하세요.');
    const found = Drive.Files.list({ q: "trashed = false and 'me' in owners and mimeType = 'application/vnd.google-apps.form' and name = '" + pending + "'",
      fields: 'nextPageToken,files(id)', pageSize: 2 });
    if (found.nextPageToken || !found.files || found.files.length !== 1) {
      throw new Error('내 드라이브에서 "' + pending + '" 제목을 확인하고 잠시 후 다시 실행하세요. 생성된 초안이 전혀 없음을 확인한 경우에만 프로젝트 설정에서 ROCKET_PENDING_TITLE 속성을 지우고 재실행하세요.');
    }
    form = FormApp.openById(found.files[0].id);
  } else {
    pending = '로켓보안 설치 중 ' + Utilities.getUuid();
    props.setProperty('ROCKET_PENDING_TITLE', pending);
    form = FormApp.create(pending, false);
  }
  props.setProperty('ROCKET_FORM_ID', form.getId());
  props.deleteProperty('ROCKET_PENDING_TITLE');
  return form;
}

function rocketBuildFields_(form) {
  const description = '운영사 에이플러스넷(로켓보안)이 상담과 회신에 필요한 신청 서비스, 회사·기관명, 업무 이메일을 수집합니다. 웹사이트와 요청 내용은 선택입니다. 응답은 30일간 보관하고 이후 일일 정리 작업에서 삭제합니다. 문의 contact@aplusnet.net';
  form.setTitle(ROCKET_FORM_TITLE).setDescription(description).setShuffleQuestions(false)
    .setConfirmationMessage('신청서를 접수했습니다. 담당자가 요청 내용을 확인한 뒤 입력하신 업무 이메일로 회신합니다.');
  const specs = [
    ['MultipleChoice', FormApp.ItemType.MULTIPLE_CHOICE, '신청 서비스', true],
    ['Text', FormApp.ItemType.TEXT, '회사·기관명', true],
    ['Text', FormApp.ItemType.TEXT, '회신받을 업무 이메일', true],
    ['Text', FormApp.ItemType.TEXT, '관련 웹사이트 또는 도메인', false],
    ['ParagraphText', FormApp.ItemType.PARAGRAPH_TEXT, '요청 내용', false],
    ['Checkbox', FormApp.ItemType.CHECKBOX, '신청 정보 처리 동의', true]
  ];
  const before = form.getItems();
  if (before.length > specs.length) throw new Error('설치 중에 초안 항목이 변경되었습니다. 초안을 확인하세요.');
  // An interrupted addItem may leave a blank item. Resume at the same position.
  const items = specs.map(([kind, type, title, required], i) => {
    if (before[i] && before[i].getType() !== type) throw new Error('초안의 ' + (i + 1) + '번째 항목 유형을 확인하세요.');
    const item = before[i] ? before[i]['as' + kind + 'Item']() : form['add' + kind + 'Item']();
    return item.setTitle(title).setRequired(required);
  });
  const maxLength = n => FormApp.createTextValidation().requireTextLengthLessThanOrEqualTo(n).build();
  items[0].setChoiceValues(ROCKET_SERVICES);
  items[1].setValidation(maxLength(80));
  items[2].setValidation(FormApp.createTextValidation().requireTextIsEmail().build());
  items[3].setValidation(maxLength(240));
  items[4].setHelpText('희망 일정과 점검 범위 또는 필요한 직무·인원을 적어 주세요. 비밀번호, 인증정보, 이력서, 고객 데이터는 입력하지 마세요.')
    .setValidation(FormApp.createParagraphTextValidation().requireTextLengthLessThanOrEqualTo(1500).build());
  items[5].setChoiceValues(['수집 항목, 이용 목적 및 보관 기간을 확인하고 동의합니다.']);
  return items[0];
}

function rocketResponders_(id) {
  function permissions() {
    const all = [];
    let token;
    do {
      const options = { includePermissionsForView: 'published', fields: 'nextPageToken,permissions(type,role,view)', pageSize: 100 };
      if (token) options.pageToken = token;
      const page = Drive.Permissions.list(id, options);
      all.push(...(page.permissions || []));
      token = page.nextPageToken;
    } while (token);
    if (!all.some(p => p.type === 'user' && p.role === 'owner') ||
        all.some(p => p.role !== 'owner' && !(p.role === 'reader' && p.view === 'published'))) {
      throw new Error('폼의 공유 설정에서 응답에 접근할 수 있는 다른 사용자의 권한을 확인하세요.');
    }
    return all.some(p => p.type === 'anyone' && p.role === 'reader' && p.view === 'published');
  }
  if (permissions()) return;
  Drive.Permissions.create({ type: 'anyone', role: 'reader', view: 'published', allowFileDiscovery: false }, id, { fields: 'id' });
  if (!permissions()) throw new Error('공개 응답 권한을 확인하지 못했습니다. 계정의 외부 공유 설정을 확인하고 재실행하세요.');
}

function rocketRetentionTrigger_() {
  const existing = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'purgeRocketIntake'
    && t.getTriggerSource() === ScriptApp.TriggerSource.CLOCK);
  if (!existing.length) ScriptApp.newTrigger('purgeRocketIntake').timeBased().inTimezone('Asia/Seoul').atHour(3).everyDays(1).create();
  for (const duplicate of existing.slice(1)) ScriptApp.deleteTrigger(duplicate);
}

function purgeRocketIntake() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const id = PropertiesService.getScriptProperties().getProperty('ROCKET_FORM_ID');
    if (!id) return;
    const form = FormApp.openById(id);
    const cutoff = Date.now() - ROCKET_RETENTION_DAYS * 86400000;
    for (const response of form.getResponses()) {
      if (response.getTimestamp().getTime() <= cutoff) form.deleteResponse(response.getId());
    }
  } finally { lock.releaseLock(); }
}
