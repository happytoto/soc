async function prepareSnippet(panel) {
  const source = panel.querySelector('textarea');
  const button = panel.querySelector('button');
  const status = panel.querySelector('output');
  try {
    const response = await fetch('./' + panel.dataset.snippet);
    if (!response.ok) throw new Error('source unavailable');
    source.value = await response.text();
    button.hidden = false;
  } catch {
    status.textContent = '파일 열기 링크에서 복사해 주세요.';
    return;
  }
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source.value);
      status.textContent = '복사했습니다. 같은 이름의 파일에 붙여 넣어 주세요.';
    } catch {
      panel.querySelector('details').open = true;
      source.focus();
      source.select();
      status.textContent = '내용을 선택했습니다. 복사 단축키 또는 기기의 복사 명령을 사용해 주세요.';
    }
  });
}
document.querySelectorAll('[data-snippet]').forEach(prepareSnippet);