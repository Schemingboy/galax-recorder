import { $, request, size, duration, statusLabel, localDate, friendlyIssue } from './ui.js';
import { verifySavedFile } from './verify-file.js';
let loading = false,
  last = '',
  pending = new Set(),
  confirmId = null,
  cleanupId = null,
  selectedId = null,
  proof = null;
// 每条录音自己的操作结果（核对中、失败原因），显示在这条录音里。
const cardNotes = new Map();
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
function focusedAction() {
  const focused = document.activeElement;
  const row = focused?.closest('.recording');
  if (!row || !focused.matches('button, summary')) return null;
  return {
    id: row.dataset.id,
    index: [...row.querySelectorAll('button, summary')].indexOf(focused),
  };
}
function restoreAction(focus) {
  if (!focus) return;
  const target = document
    .querySelector('.recording[data-id="' + CSS.escape(focus.id) + '"]')
    ?.querySelectorAll('button, summary')[focus.index];
  if (target && !target.disabled) target.focus({ preventScroll: true });
}
async function closeCleanup() {
  const focus = selectedId;
  if (selectedId) cardNotes.delete(selectedId);
  cleanupId = confirmId = selectedId = proof = null;
  last = '';
  await refresh();
  if (focus && document.activeElement === document.body)
    document
      .querySelector('.recording[data-id="' + CSS.escape(focus) + '"] > .utility button:last-child')
      ?.focus({ preventScroll: true });
}
function render(items) {
  const focus = focusedAction();
  const expanded = new Set(
    [...document.querySelectorAll('.recovery-help[open]')].map(
      (node) => node.closest('.recording').dataset.id,
    ),
  );
  const names = new Set(
    [...document.querySelectorAll('.file-info[open]')].map(
      (node) => node.closest('.recording').dataset.id,
    ),
  );
  const fragment = document.createDocumentFragment();
  for (const session of items) {
    const row = element('article', null, 'recording');
    row.dataset.id = session.id;
    const top = element('div', null, 'recording-top'),
      title = element('h2', session.title || '网页录音'),
      canceled =
        session.exportState === 'interrupted' &&
        session.exportError === 'USER_CANCELED' &&
        !session.exportedAt,
      state = element('span', canceled ? '保存已取消' : statusLabel(session), 'state');
    state.dataset.complete = String(session.exportState === 'complete');
    if (session.state === 'recording') state.dataset.recording = 'true';
    top.append(title, state);
    row.append(top);
    const meta = element(session.name ? 'summary' : 'div', null, 'meta');
    meta.append(element('span', localDate(session.startedAt), 'date'));
    if (session.endedAt)
      meta.append(element('span', duration(session.endedAt - session.startedAt), 'duration'));
    meta.append(element('span', size(session.exportBytes || session.bytes)));
    if (session.state !== 'legacy')
      meta.append(element('span', session.microphone ? '网页 + 麦克风' : '网页'));
    if (session.scheduledAt) meta.append(element('span', '定时开始'));
    if (session.stopReason === 'silence-timeout') meta.append(element('span', '无声停止'));
    if (session.name) {
      const info = element('details', null, 'file-info');
      info.open = names.has(session.id);
      meta.setAttribute('aria-description', '展开查看文件名');
      info.append(meta, element('p', session.name, 'filename'));
      row.append(info);
    } else row.append(meta);
    const notes = document.createDocumentFragment();
    const active = ['recording', 'starting', 'stopping'].includes(session.state),
      working =
        pending.has(session.id) || ['preparing', 'downloading'].includes(session.exportState);
    const actions = element('div', null, 'utility');
    if (session.bytes && !active) {
      if (session.exportState === 'complete')
        actions.append(button('定位', () => operate('show', session.id), working));
      actions.append(
        button(
          ['interrupted', 'complete'].includes(session.exportState) ? '重新保存' : '保存',
          () => operate('export', session.id),
          working,
        ),
      );
      if (session.exportState === 'complete' && session.state !== 'legacy')
        actions.append(
          button(
            '清理',
            () => {
              selectedId = session.id;
              proof = null;
              confirmId = null;
              cleanupId = session.id;
              refresh();
            },
            working,
          ),
        );
    }
    const issue =
      friendlyIssue(
        (!canceled && session.exportError) ||
          [session.issue, session.exportNote, session.keepNote].filter(Boolean).join('；'),
      ) + (session.retryAt ? '，稍后自动再试' : '');
    if (!active && !session.bytes && session.state === 'failed') {
      const help = element('details', null, 'recovery-help');
      help.open = expanded.has(session.id);
      help.append(element('summary', '检查'));
      help.append(element('p', '本次没有可找回的录音'));
      help.append(
        element(
          'p',
          session.microphone ? '检查网页和麦克风声音，再试录。' : '确认网页有声音，再试录。',
        ),
      );
      if (session.microphone) {
        const controls = element('div', null, 'utility');
        controls.append(button('设置', () => operate('open-microphone', session.id)));
        help.append(controls);
      }
      if (issue) help.append(element('p', issue, 'detail-note'));
      notes.append(help);
    } else if (issue) notes.append(element('p', issue, 'issue'));
    const local = cardNotes.get(session.id);
    if (
      local &&
      local.text !== issue &&
      !(canceled && local.text === friendlyIssue(session.exportError))
    )
      notes.append(element('p', local.text, local.info ? 'issue info' : 'issue'));
    row.append(notes);
    if (actions.childElementCount) row.append(actions);
    if (cleanupId === session.id) {
      const cleanup = element('div', null, 'cleanup'),
        choices = element('div', null, 'utility');
      cleanup.append(element('span', '选中已保存的录音文件，核对一致后清理备份。'));
      choices.append(
        button(
          '选择',
          () => {
            $('saved-file').value = '';
            $('saved-file').click();
          },
          working,
        ),
        button('取消', closeCleanup, working),
      );
      cleanup.append(choices);
      row.append(cleanup);
    }
    if (confirmId === session.id) {
      const cleanup = element('div', null, 'cleanup'),
        choices = element('div', null, 'utility');
      cleanup.append(element('span', '核对一致。清理备份后，录音文件仍保留。'));
      const clean = button(
        '清理',
        () => {
          confirmId = null;
          operate('clean', session.id);
        },
        working,
      );
      clean.classList.add('danger');
      choices.append(button('保留', closeCleanup, working), clean);
      cleanup.append(choices);
      row.append(cleanup);
    }
    fragment.append(row);
  }
  $('recordings').replaceChildren(fragment);
  $('empty').hidden = items.length > 0;
  $('empty').textContent = '暂无录音';
  restoreAction(focus);
}
async function refresh() {
  if (loading) return;
  loading = true;
  try {
    const items = await request('library'),
      key = JSON.stringify([items, [...pending], confirmId, cleanupId, [...cardNotes]]);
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
  const focus = focusedAction();
  let moved = false;
  const movedFocus = () => {
    moved = true;
  };
  // 禁用按钮会暂时失去焦点；只在用户没有转向其他操作时恢复。
  const events = ['pointerdown', 'keydown', 'focusin'];
  for (const event of events) document.addEventListener(event, movedFocus);
  pending.add(sessionId);
  cardNotes.delete(sessionId);
  await refresh();
  try {
    await request(type, { sessionId, ...(type === 'clean' ? { proof } : {}) });
  } catch (error) {
    cardNotes.set(sessionId, { text: error.message });
  } finally {
    pending.delete(sessionId);
    await refresh();
    for (const event of events) document.removeEventListener(event, movedFocus);
    if (!moved && document.activeElement === document.body) restoreAction(focus);
  }
}
$('settings').addEventListener('click', () => request('open-microphone'));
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
  cardNotes.set(id, { text: '核对文件中', info: true });
  await refresh();
  try {
    const verified = await verifySavedFile(id, file);
    if (selectedId !== id) return;
    proof = verified;
    cleanupId = null;
    confirmId = id;
    cardNotes.delete(id);
  } catch (error) {
    if (selectedId !== id) return;
    proof = null;
    cardNotes.set(id, { text: error.message });
  } finally {
    if (cardNotes.get(id)?.info) cardNotes.delete(id);
    pending.delete(id);
    await refresh();
  }
});
await refresh();
const timer = setInterval(refresh, 2500);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
