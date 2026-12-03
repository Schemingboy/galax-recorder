import { $, request, size, duration, statusLabel, localDate, friendlyIssue } from './ui.js';
import { verifySavedFile } from './verify-file.js';
let loading = false,
  last = '',
  pending = new Set(),
  confirmId = null,
  selectedId = null,
  proof = null;
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label, callback, disabled = false) {
  const node = element('button', label);
  node.disabled = disabled;
  node.addEventListener('click', callback);
  return node;
}
function render(items) {
  const focused = document.activeElement,
    focusedRow = focused?.closest('.recording');
  const focusId = focusedRow?.dataset.id,
    focusIndex = focusedRow ? [...focusedRow.querySelectorAll('button')].indexOf(focused) : -1;
  const fragment = document.createDocumentFragment();
  for (const session of items) {
    const row = element('article', null, 'recording');
    row.dataset.id = session.id;
    const top = element('div', null, 'recording-top'),
      title = element('h2', session.title || '杜康坊录音'),
      state = element('span', statusLabel(session), 'state');
    state.dataset.complete = String(session.exportState === 'complete');
    top.append(title, state);
    row.append(top);
    const meta = element('div', null, 'meta');
    meta.append(
      element('span', localDate(session.startedAt)),
      element('span', size(session.bytes)),
    );
    if (session.endedAt)
      meta.append(element('span', duration(session.endedAt - session.startedAt)));
    if (session.state !== 'legacy')
      meta.append(element('span', session.microphone ? '房间 + 我的声音' : '房间声音'));
    if (session.stopReason === 'silence-timeout') meta.append(element('span', '无声自动结束'));
    row.append(meta);
    const active = ['recording', 'starting', 'stopping'].includes(session.state),
      working =
        pending.has(session.id) || ['preparing', 'downloading'].includes(session.exportState);
    const actions = element('div', null, 'utility');
    if (session.bytes && !active) {
      actions.append(
        button(
          session.exportState === 'interrupted' ? '重试' : '导出',
          () => operate('export', session.id),
          working,
        ),
      );
      if (session.exportState === 'complete')
        actions.append(button('定位', () => operate('show', session.id), working));
      if (session.exportState === 'complete' && session.state !== 'legacy')
        actions.append(
          button(
            '清理',
            () => {
              selectedId = session.id;
              proof = null;
              confirmId = null;
              $('saved-file').value = '';
              $('saved-file').click();
            },
            working,
          ),
        );
    }
    row.append(actions);
    if (confirmId === session.id) {
      const cleanup = element('div', null, 'cleanup'),
        choices = element('div', null, 'utility');
      cleanup.append(element('span', '成品内容吻合，清理备份？'));
      choices.append(
        button('保留', () => {
          confirmId = null;
          last = '';
          refresh();
        }),
        button(
          '清理',
          () => {
            confirmId = null;
            operate('clean', session.id);
          },
          working,
        ),
      );
      cleanup.append(choices);
      row.append(cleanup);
    }
    const issue = friendlyIssue(session.exportError || session.issue);
    if (issue) row.append(element('p', issue, 'issue'));
    row.append(element('p', session.name, 'filename'));
    fragment.append(row);
  }
  $('recordings').replaceChildren(fragment);
  $('empty').hidden = items.length > 0;
  $('empty').textContent = '暂无录音';
  if (focusId && focusIndex >= 0)
    document
      .querySelector('.recording[data-id="' + CSS.escape(focusId) + '"]')
      ?.querySelectorAll('button')
      [focusIndex]?.focus({ preventScroll: true });
}
async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const items = await request('library'),
      key = JSON.stringify([items, [...pending], confirmId]);
    if (key !== last) {
      render(items);
      last = key;
    }
  } catch (error) {
    $('notice').textContent = error.message;
    $('notice').hidden = false;
    $('empty').textContent = '暂未读取';
  } finally {
    loading = false;
  }
}
async function operate(type, sessionId) {
  if (pending.has(sessionId)) return;
  pending.add(sessionId);
  $('notice').hidden = true;
  await refresh();
  try {
    await request(type, { sessionId, ...(type === 'clean' ? { proof } : {}) });
  } catch (error) {
    $('notice').textContent = error.message;
    $('notice').hidden = false;
  } finally {
    pending.delete(sessionId);
    await refresh();
  }
}
$('refresh').addEventListener('click', () => {
  $('notice').hidden = true;
  last = '';
  refresh();
});
$('saved-file').addEventListener('change', async () => {
  const id = selectedId,
    file = $('saved-file').files[0];
  if (!id || !file) return;
  pending.add(id);
  $('notice').textContent = '核验文件中';
  $('notice').hidden = false;
  await refresh();
  try {
    proof = await verifySavedFile(id, file);
    confirmId = id;
    $('notice').hidden = true;
  } catch (error) {
    proof = null;
    $('notice').textContent = error.message;
  } finally {
    pending.delete(id);
    await refresh();
  }
});
await refresh();
const timer = setInterval(refresh, 2500);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
