import {
  $,
  request,
  size,
  duration,
  statusLabel,
  fileGone,
  localDate,
  friendlyIssue,
} from './ui.js';
import { t, locale, trMsg, localizeDocument } from './i18n.js';
localizeDocument();
import { verifySavedFile } from './verify-file.js';
import { LIGHT_POINTS, unpackLight, sky } from './light.js';
import { createCamera } from './moon.js';
let loading = null,
  queued = null,
  last = '',
  pending = new Set(),
  confirmId = null,
  cleanupId = null,
  selectedId = null,
  proof = null,
  // 等用户确认删除的：一条录音的编号，或 GONE 表示收起来的那些。ids 在问的那一刻就定下。
  doomed = null,
  allShown = false,
  goneOpen = false,
  offline = false;
const GONE = 'gone',
  FIRST = 8;
// 这次打开页面时在主列表里露过面的，文件不见了也留在原位，不当着人的面跳走。
const placed = new Set();
// 每条录音自己的操作结果（核对中、失败原因），显示在这条录音里。act 是此刻该给的那个动作。
const cardNotes = new Map();
// 展开的录音。列表整块重排，展开与否只记在这里。
const opened = new Set();
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(act, label, callback, disabled = false) {
  const node = element('button', label);
  node.dataset.act = act;
  node.disabled = disabled;
  node.addEventListener('click', callback);
  return node;
}
const rowOf = (id) => document.querySelector('.recording[data-id="' + CSS.escape(id) + '"]');
// 焦点按动作记，不按第几个：同一个动作会随状态换位置。
function focusedAction() {
  const focused = document.activeElement;
  const row = focused?.closest('.recording');
  return row && focused.dataset.act ? { id: row.dataset.id, act: focused.dataset.act } : null;
}
function focusAction(id, act) {
  const row = rowOf(id),
    target = row?.querySelector('[data-act="' + act + '"]');
  if (target?.disabled) return;
  // 动作做完就收起了，焦点退回这条的标题，不掉到页首。
  const next = target?.checkVisibility() ? target : row?.querySelector('[data-act="open"]');
  next?.focus({ preventScroll: true });
}
function restoreAction(focus) {
  if (focus) focusAction(focus.id, focus.act);
}
const adrift = () => document.activeElement === document.body;
async function closeCleanup() {
  const id = selectedId;
  if (id) cardNotes.delete(id);
  cleanupId = confirmId = selectedId = proof = null;
  await refresh();
  if (id) focusAction(id, 'clean');
}
function toggle(id) {
  const row = rowOf(id),
    open = !opened.has(id);
  opened[open ? 'add' : 'delete'](id);
  for (const node of row.querySelectorAll('[aria-expanded]'))
    node.setAttribute('aria-expanded', String(open));
  const more = row.querySelector('.more');
  more.hidden = !open;
  // 只在用户点开时动一下；列表自己刷新时不重播。
  if (open && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    more.animate([{ opacity: 0, transform: 'translateY(-4px)' }, {}], {
      duration: 160,
      easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
    });
}
// 每场录完的月光。画一次就留着，列表每次重排直接用。
const PHOTO = [84, 64];
const photos = new Map();
const isActive = (session) => ['starting', 'recording', 'stopping'].includes(session.state);
let camera = null;
// 正在录的、以前没存月光的，拍一片那个钟点的静海，不留灰块。
const CALM = ' calm',
  STILL = new Uint8Array(LIGHT_POINTS);
function moonOf(session) {
  const lit = session.light && !isActive(session),
    key = session.id + (lit ? '' : CALM),
    canvas = element('canvas', null, 'moon');
  canvas.setAttribute('aria-hidden', 'true');
  const photo = photos.get(key);
  if (photo) develop(canvas, photo);
  if (!photos.has(key)) {
    photos.set(key, null);
    camera ||= createCamera(...PHOTO, (id, bitmap) => {
      photos.set(id, bitmap);
      const spot = rowOf(id.replace(CALM, ''))?.querySelector('.moon');
      if (spot) develop(spot, bitmap);
    });
    camera.then((shoot) =>
      shoot?.({
        id: key,
        startedAt: session.startedAt,
        endedAt: session.endedAt || session.startedAt,
        light: lit ? unpackLight(session.light) : STILL,
      }),
    );
  }
  return canvas;
}
function develop(canvas, bitmap) {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  canvas.dataset.ready = '';
}
const DAY = 86_400_000;
const midnight = (value) => new Date(value).setHours(0, 0, 0, 0);
// 找录音时记得的是「昨天那场」「周五那场」。
function when(value) {
  const date = new Date(value),
    days = Math.round((midnight(Date.now()) - midnight(value)) / DAY),
    part = (options) => date.toLocaleString(locale(), options),
    time = part({ hour: '2-digit', minute: '2-digit', hour12: false });
  if (days === 0 || days === 1)
    return (days ? t('昨天 ', 'Yesterday ') : t('今天 ', 'Today ')) + time;
  const year = date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
  return [part({ ...year, month: 'long', day: 'numeric' }), part({ weekday: 'short' }), time].join(
    ' ',
  );
}
// 空格隔开的每个词都要对上：标题、文件名里的站点名、日期都能搜。
const matches = (session, words) => {
  const text = [
    session.title,
    session.name,
    localDate(session.startedAt),
    when(session.startedAt),
    new Date(session.startedAt).toLocaleDateString(locale(), { month: 'long', day: 'numeric' }),
  ]
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
};
// 播放条在列表外面，列表刷新时声音不断。
let playing = null,
  playUrl = '',
  reader = null;
// 正在放的那条，月亮上是暂停；声音停了就变回播放。
function markPlaying() {
  for (const row of document.querySelectorAll('.recording')) {
    const key = row.querySelector('[data-act="play"]');
    if (!key) continue;
    const mine = row.dataset.id === playing,
      sounding = mine && !!playUrl && !$('audio').paused;
    row.toggleAttribute('data-playing', mine);
    row.toggleAttribute('data-sounding', sounding);
    key.setAttribute(
      'aria-label',
      (sounding ? t('暂停 ', 'Pause ') : t('播放 ', 'Play ')) + key.dataset.name,
    );
  }
}
for (const event of ['play', 'pause', 'ended']) $('audio').addEventListener(event, markPlaying);
function stopPlaying() {
  playing = null;
  reader?.terminate();
  reader = null;
  $('audio').removeAttribute('src');
  $('audio').load();
  if (playUrl) URL.revokeObjectURL(playUrl);
  playUrl = '';
  $('player').hidden = true;
  markPlaying();
}
function play(session) {
  if (playing === session.id) {
    // 还在打开时再点一次，不重头来。
    if (!playUrl) return;
    return $('audio').paused ? $('audio').play() : $('audio').pause();
  }
  // 换一场时，上一场可能还没打开完。
  if (cardNotes.get(playing)?.info) cardNotes.delete(playing);
  stopPlaying();
  playing = session.id;
  cardNotes.set(session.id, { text: t('正在打开', 'Opening'), info: true });
  refresh();
  const failed = (text) => {
    cardNotes.set(session.id, { text, act: 'show' });
    stopPlaying();
    refresh();
  };
  reader = new Worker('play-worker.js', { type: 'module' });
  reader.postMessage(session.id);
  reader.onerror = () =>
    failed(
      t('没能打开这场录音，请打开文件夹播放', 'Could not play here. Open the folder instead.'),
    );
  reader.onmessage = ({ data }) => {
    if (data.error) return failed(trMsg(data.error));
    reader.terminate();
    reader = null;
    cardNotes.delete(session.id);
    playUrl = URL.createObjectURL(data.blob);
    $('player-title').textContent = titleOf(session) + ' · ' + when(session.startedAt);
    $('player').hidden = false;
    $('audio').src = playUrl;
    $('audio')
      .play()
      .catch(() => {});
    refresh();
  };
}
$('player-close').addEventListener('click', () => {
  const id = playing;
  stopPlaying();
  if (id) focusAction(id, 'play');
});
$('search').addEventListener('input', () => refresh());
const titleOf = (session) => session.title || t('网页录音', 'Tab recording');
const SVG = 'http://www.w3.org/2000/svg';
function glyph(path) {
  const svg = document.createElementNS(SVG, 'svg'),
    shape = document.createElementNS(SVG, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}
// 每场一片海，月亮就是播放键。放不了的那几种只是月亮，不是键。
function skyOf(session) {
  const playable =
      session.bytes && session.nextSeq && !isActive(session) && session.state !== 'legacy',
    tile = playable ? button('play', null, () => play(session)) : element('div'),
    disc = element('span', null, 'disc');
  tile.classList.add('sky');
  if (session.state === 'recording') disc.dataset.recording = '';
  if (session.state === 'failed' && !session.bytes) tile.dataset.silent = '';
  sky(new Date(session.startedAt).getHours()).forEach((hex, i) =>
    tile.style.setProperty(['--top', '--horizon', '--water', '--moon'][i], '#' + hex),
  );
  tile.append(moonOf(session));
  if (playable) {
    tile.dataset.name = titleOf(session) + ' ' + when(session.startedAt);
    disc.append(glyph('M8.5 5.5v13l10.5-6.5z'), glyph('M7.5 6h3v12h-3zM13.5 6h3v12h-3z'));
  }
  tile.append(disc);
  return tile;
}
// 一条录音此刻的样子：state 只在不是「已保存」时才有，need 是不等用户去找就该露出来的那个动作。
function describe(session) {
  const active = isActive(session),
    gone = fileGone(session),
    saved = session.exportState === 'complete' && !gone,
    canceled =
      session.exportState === 'interrupted' &&
      session.exportError === 'USER_CANCELED' &&
      !session.exportedAt,
    silent = !active && !session.bytes && session.state === 'failed',
    saving = ['preparing', 'downloading'].includes(session.exportState),
    local = cardNotes.get(session.id);
  let state = canceled ? t('保存已取消', 'Save canceled') : statusLabel(session),
    issue = friendlyIssue(
      (!canceled && session.exportError) ||
        [session.issue, session.exportNote].filter(Boolean).join('；'),
    );
  if (gone) {
    state = t('文件已不在', 'File moved');
    issue = '';
  }
  // 已经存好了，就不再说「会自动保存」。
  if (saved)
    issue = issue
      .replace('；已录部分会自动保存', '')
      .replace(/; captured audio will be saved automatically/g, '');
  if (session.retryAt) issue += t('，稍后自动再试', ' Retrying automatically.');
  const actions = [];
  if (session.bytes && !active && !saving) {
    if (saved) actions.push('show');
    actions.push('save');
    if (saved && session.state !== 'legacy') actions.push('clean');
  }
  if (!saved && !active && !saving && session.state !== 'legacy') actions.push('discard');
  let need = null;
  if (silent) need = 'check';
  // 文件多半是用户自己删的，不催他重新保存；点了「打开文件夹」没找到，才递过去。
  else if (!saved && !gone) need = actions.includes('save') ? 'save' : null;
  else if (local?.act) need = local.act;
  // 这条自己的状态已经说了同一件事，就不再说第二遍。
  const told =
    local &&
    !local.info &&
    local.text !== issue &&
    !(local.act === 'save' && !saved) &&
    !(canceled && local.text === friendlyIssue(session.exportError))
      ? local.text
      : '';
  return {
    silent,
    need,
    saved,
    issue,
    told,
    busy: local?.info ? local.text : '',
    state: state === t('已保存', 'Saved') ? '' : state,
    actions: actions.filter((act) => act !== need),
  };
}
function render(items) {
  $('search').hidden = items.length < 4 && !$('search').value;
  const total = items.length,
    words = $('search').hidden ? [] : $('search').value.toLowerCase().split(/\s+/).filter(Boolean);
  items = items.filter((session) => matches(session, words));
  const focus = focusedAction(),
    all = items;
  // 搜索时什么都不收。平时把文件已不在的收成一行，太多时先露最近几场；要用户动手的不收。
  const gone = words.length ? [] : items.filter((s) => fileGone(s) && !placed.has(s.id));
  items = items.filter((s) => !gone.includes(s));
  const rest =
    words.length || allShown || items.length <= FIRST + 2
      ? []
      : items.slice(FIRST).filter((s) => !isActive(s) && !describe(s).need && !placed.has(s.id));
  const main = items.filter((s) => !rest.includes(s));
  if (!words.length) for (const session of main) placed.add(session.id);
  $('recordings').replaceChildren(...main.map((session) => rowFor(session)));
  $('older').hidden = !rest.length;
  $('older').textContent = t('更早的 ' + rest.length + ' 场', 'Show ' + rest.length + ' older');
  renderGone(gone);
  markPlaying();
  $('empty').hidden = all.length > 0;
  $('empty').textContent = total ? t('没有找到', 'No matches') : t('暂无录音', 'No recordings');
  restoreAction(focus);
}
const spoken = (ms) => {
  const minutes = Math.round(ms / 60_000),
    hours = Math.floor(minutes / 60);
  if (!minutes) return t('不到 1 分钟', 'less than 1 min');
  return [hours && hours + t(' 小时', ' hr'), minutes % 60 && (minutes % 60) + t(' 分钟', ' min')]
    .filter(Boolean)
    .join(' ');
};
function renderGone(gone) {
  const asking = doomed?.key === GONE;
  $('gone').hidden = !gone.length;
  $('gone-count').textContent = t(gone.length + ' 场', String(gone.length));
  $('gone-head').setAttribute('aria-expanded', String(goneOpen));
  $('gone-body').hidden = !goneOpen;
  const long = asking
    ? gone
        .filter((s) => doomed.ids.includes(s.id))
        .reduce((n, s) => n + (s.endedAt - s.startedAt || 0), 0)
    : 0;
  $('gone-note').textContent = asking
    ? t(
        '这 ' + doomed.ids.length + ' 场共 ' + spoken(long) + '，只剩这份备份，删掉就找不回来了。',
        `Delete ${doomed.ids.length} backup(s) (${spoken(long)})? This cannot be undone.`,
      )
    : t(
        '录音文件被删掉或移走了，浏览器里还留着备份，能播放，也能重新保存。',
        'These saved files were moved or deleted. Browser backups remain and can be played or saved again.',
      );
  $('gone-ask').hidden = asking;
  $('gone-keep').hidden = $('gone-delete').hidden = !asking;
  $('gone-delete').textContent = asking
    ? t('删除 ' + doomed.ids.length + ' 场', 'Delete ' + doomed.ids.length)
    : '';
  $('gone-keep').disabled = $('gone-delete').disabled = pending.has(GONE);
  $('gone-list').replaceChildren(...(goneOpen ? gone.map((s) => rowFor(s, true)) : []));
}
async function redraw() {
  last = '';
  await refresh();
}
$('older').addEventListener('click', async () => {
  const id = document.querySelector('#recordings .recording:last-child')?.dataset.id;
  allShown = true;
  await redraw();
  const next = (id && rowOf(id)?.nextElementSibling) || document.querySelector('.recording');
  if (next) focusAction(next.dataset.id, 'open');
});
$('gone-head').addEventListener('click', () => {
  goneOpen = !goneOpen;
  if (doomed?.key === GONE) doomed = null;
  redraw();
});
$('gone-ask').addEventListener('click', async () => {
  doomed = { key: GONE, ids: [...$('gone-list').children].map((row) => row.dataset.id) };
  await redraw();
  $('gone-keep').focus();
});
$('gone-keep').addEventListener('click', async () => {
  doomed = null;
  await redraw();
  $('gone-ask').focus();
});
$('gone-delete').addEventListener('click', async () => {
  if (pending.has(GONE)) return;
  const { ids } = doomed;
  pending.add(GONE);
  if (ids.includes(playing)) stopPlaying();
  await redraw();
  try {
    await request('discard', { sessionIds: ids });
    $('notice').hidden = true;
  } catch (error) {
    $('notice').textContent = trMsg(error.message);
    $('notice').hidden = false;
  }
  pending.delete(GONE);
  doomed = null;
  await redraw();
  if (adrift()) ($('gone').hidden ? $('refresh') : $('gone-head')).focus({ preventScroll: true });
});
function rowFor(session, folded = false) {
  const id = session.id,
    now = describe(session),
    working = pending.has(id),
    open = opened.has(id),
    row = element('article', null, 'recording'),
    title = element('h2'),
    name = button('open', titleOf(session), () => toggle(id)),
    more = element('div', null, 'more'),
    // 核对文件时的进度和结果写在核对那一步旁边。
    cleaning = cleanupId === id || confirmId === id;
  row.dataset.id = id;
  more.id = 'more-' + id;
  more.hidden = !open;
  name.setAttribute('aria-expanded', String(open));
  name.setAttribute('aria-controls', more.id);
  title.append(name);
  const long = session.endedAt && !now.silent ? duration(session.endedAt - session.startedAt) : '',
    time = long && element('span', long, 'duration'),
    meta = element('p', null, 'meta');
  meta.id = 'meta-' + id;
  name.setAttribute('aria-describedby', meta.id + ' time-' + id);
  if (time) time.id = 'time-' + id;
  const date = element('span', null, 'date');
  // 最窄的屏放不下星期，单独包起来好收掉。
  const weekPattern = /( 周.| (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b)/;
  for (const part of when(session.startedAt).split(weekPattern))
    date.append(
      element(
        'span',
        part,
        part.startsWith(' 周') || /^ (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(part) ? 'week' : null,
      ),
    );
  meta.append(date);
  // 右边那一格平时放时长；要用户动手时让给动作。
  if (time && now.need) meta.append(time);
  if (now.busy && !cleaning) meta.append(element('span', now.busy, 'busy'));
  else if (now.state && !(folded && fileGone(session))) {
    const state = element('span', now.state, 'state');
    if (now.need) state.dataset.tone = 'warning';
    if (session.state === 'recording') state.dataset.tone = 'recording';
    meta.append(state);
  }
  row.append(skyOf(session), title, meta);
  if (time && !now.need) row.append(time);
  const act = {
    show: () => button('show', t('打开文件夹', 'Open folder'), () => operate('show', id), working),
    save: () =>
      button(
        'save',
        ['interrupted', 'complete'].includes(session.exportState)
          ? t('重新保存', 'Save again')
          : t('保存', 'Save'),
        () => operate('export', id),
        working,
      ),
    clean: () =>
      button(
        'clean',
        t('清理备份', 'Clean backup'),
        async () => {
          selectedId = cleanupId = id;
          proof = confirmId = null;
          await refresh();
          focusAction(id, 'pick');
        },
        working,
      ),
    discard: () =>
      button(
        'discard',
        t('删除', 'Delete'),
        async () => {
          doomed = { key: id, ids: [id] };
          await refresh();
          focusAction(id, 'spare');
        },
        working,
      ),
    check: () => {
      const node = button('check', t('检查', 'Check'), () => toggle(id));
      node.setAttribute('aria-expanded', String(open));
      node.setAttribute('aria-controls', more.id);
      return node;
    },
  };
  for (const text of [!now.silent && now.issue, !cleaning && now.told])
    if (text) {
      const note = element('p', text, 'issue');
      note.toggleAttribute('data-need', !!now.need);
      row.append(note);
    }
  if (now.need) {
    const need = utility(act[now.need]());
    need.classList.add('need');
    row.append(need);
  }
  if (now.silent) {
    more.append(
      element('p', t('本次没有可找回的录音', 'No recoverable audio in this session.')),
      element(
        'p',
        session.microphone
          ? t('检查网页和麦克风声音，再试录。', 'Check tab and microphone sound, then try again.')
          : t('确认网页有声音，再试录。', 'Make sure the tab is playing audio, then try again.'),
      ),
    );
    if (now.issue) more.append(element('p', now.issue));
    if (session.microphone)
      more.append(
        utility(
          button('settings', t('设置', 'Settings'), () => operate('open-microphone', id)),
          ...(doomed?.key === id ? [] : [act.discard()]),
        ),
      );
    else if (doomed?.key !== id) more.append(utility(act.discard()));
    if (doomed?.key === id) more.append(discardStep(id, now, working));
  } else {
    const facts = element('p', null, 'facts');
    if (now.saved && !now.state) facts.append(element('span', t('已保存', 'Saved')));
    facts.append(element('span', size(session.exportBytes || session.bytes)));
    if (session.state !== 'legacy')
      facts.append(
        element('span', session.microphone ? t('网页 + 麦克风', 'Tab + Mic') : t('网页', 'Tab')),
      );
    if (session.scheduledAt) facts.append(element('span', t('定时开始', 'Scheduled')));
    if (session.stopReason === 'silence-timeout')
      facts.append(element('span', t('无声停止', 'Silence stop')));
    more.append(facts);
    if (session.name) more.append(element('p', session.name, 'filename'));
    if (doomed?.key === id) more.append(discardStep(id, now, working));
    else if (cleaning) more.append(cleanupStep(id, now, working));
    else if (now.actions.length) more.append(utility(...now.actions.map((key) => act[key]())));
  }
  row.append(more);
  return row;
}
function utility(...nodes) {
  const group = element('div', null, 'utility');
  group.append(...nodes);
  return group;
}
function discardStep(id, now, working) {
  const step = element('div', null, 'cleanup'),
    remove = button('remove', t('删除', 'Delete'), () => operate('discard', id), working);
  remove.classList.add('danger');
  step.append(
    element(
      'p',
      now.silent
        ? t('删掉这条记录？', 'Delete this entry?')
        : t(
            '只剩这份备份，删掉就找不回来了。',
            'Only this backup remains. Deleting cannot be undone.',
          ),
    ),
    utility(
      button(
        'spare',
        t('不删', 'Keep'),
        async () => {
          doomed = null;
          await refresh();
          focusAction(id, 'discard');
        },
        working,
      ),
      remove,
    ),
  );
  return step;
}
// 清理那几步占用动作原来的位置：先选文件核对，核对一致再确认一次。
function cleanupStep(id, now, working) {
  const step = element('div', null, 'cleanup');
  if (now.told) step.append(element('p', now.told, 'issue'));
  if (confirmId === id) {
    const clean = button('confirm', t('清理', 'Clean'), () => operate('clean', id), working);
    clean.classList.add('danger');
    step.append(
      element(
        'p',
        t(
          '核对一致。清理备份后，这条会从录音库移走，录音文件仍保留。',
          'File verified. Cleaning removes this entry from the Library; the saved file stays.',
        ),
      ),
      utility(button('keep', t('保留', 'Keep'), closeCleanup, working), clean),
    );
  } else
    step.append(
      element(
        'p',
        now.busy ||
          t(
            '选中已保存的录音文件，核对一致后清理备份。',
            'Choose the saved audio file to verify before cleaning.',
          ),
      ),
      utility(
        button(
          'pick',
          t('选择', 'Choose file'),
          () => {
            $('saved-file').value = '';
            $('saved-file').click();
          },
          working,
        ),
        button('cancel', t('取消', 'Cancel'), closeCleanup, working),
      ),
    );
  return step;
}
// 正在读的时候又有人要刷新，就读完再来一次；直接丢掉的话，打的字要等下一轮才生效。
function refresh() {
  if (loading)
    return (queued ||= loading.then(() => {
      queued = null;
      return refresh();
    }));
  return (loading = load().finally(() => (loading = null)));
}
async function load() {
  try {
    const items = await request('library'),
      key = JSON.stringify([
        items,
        [...pending],
        confirmId,
        cleanupId,
        doomed,
        [...cardNotes],
        $('search').value,
        // 过了零点，「今天」要变成「昨天」。
        midnight(Date.now()),
      ]);
    // 后台刚启动时会有一次连不上；连上了就把那句话收走。
    if (offline) $('notice').hidden = true;
    offline = false;
    if (key !== last) {
      render(items);
      last = key;
    }
  } catch (error) {
    offline = true;
    $('notice').textContent = trMsg(error.message);
    $('notice').hidden = false;
    $('empty').textContent = t('暂未读取', 'Unavailable');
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
  const row = rowOf(sessionId),
    neighbour = (row?.nextElementSibling || row?.previousElementSibling)?.dataset.id;
  if (['clean', 'discard'].includes(type) && playing === sessionId) stopPlaying();
  await refresh();
  try {
    await request(type, { sessionId, ...(type === 'clean' ? { proof } : {}) });
  } catch (error) {
    // 文件找不到了，接下来要做的就是重新保存。
    cardNotes.set(sessionId, {
      text: trMsg(error.message),
      ...(type === 'show' ? { act: 'save' } : {}),
    });
  } finally {
    if (type === 'clean') confirmId = null;
    if (type === 'discard') doomed = null;
    pending.delete(sessionId);
    await refresh();
    for (const event of events) document.removeEventListener(event, movedFocus);
    if (!moved && adrift()) {
      if (rowOf(sessionId)) restoreAction(focus);
      else if (neighbour) focusAction(neighbour, 'open');
    }
  }
}
$('settings').addEventListener('click', () => request('open-microphone'));
$('refresh').addEventListener('click', () => {
  $('notice').hidden = true;
  placed.clear();
  redraw();
});
$('saved-file').addEventListener('change', async () => {
  const id = selectedId,
    file = $('saved-file').files[0];
  if (!id || !file) return;
  pending.add(id);
  cardNotes.set(id, { text: t('核对文件中', 'Verifying file'), info: true });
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
    cardNotes.set(id, { text: trMsg(error.message) });
  } finally {
    if (cardNotes.get(id)?.info) cardNotes.delete(id);
    pending.delete(id);
    await refresh();
    // 停在「保留」或「选择」上，不替用户停在「清理」。
    if (selectedId === id && adrift()) focusAction(id, confirmId === id ? 'keep' : 'pick');
  }
});
await refresh();
const timer = setInterval(refresh, 2500);
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
