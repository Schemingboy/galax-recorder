import { $, request, duration, statusLabel, friendlyIssue, createChannel } from './ui.js';
import { t, trMsg, localizeDocument } from './i18n.js';
localizeDocument();
import { isCapturableUrl } from './sites.js';
import { SILENCE_OPTIONS } from './silence.js';
import { Wheel } from './wheel.js';
import { LIGHT_STEP_MS, unpackLight } from './light.js';
import { createMoon } from './moon.js';
let snapshot = null,
  tab = null,
  busy = false,
  loading = false,
  actionError = '',
  connectionError = '',
  pendingSilence = null,
  silenceTimer = 0,
  startAt = 0;
const two = (n) => String(n).padStart(2, '0');
const switches = new Map();
// 今天的时间只写钟点；跨过午夜写「明天」，不让用户自己推算。
function clock(time, now = Date.now()) {
  const d = new Date(time);
  const hm = two(d.getHours()) + ':' + two(d.getMinutes());
  return d.toDateString() === new Date(now).toDateString() ? hm : t('明天 ', 'Tomorrow ') + hm;
}
// 没选时间时滚筒停在下一个半点，至少留 5 分钟：多数安排都在整点或半点开始。
function suggested() {
  const d = new Date(Date.now() + 5 * 60_000);
  d.setMinutes(Math.ceil((d.getMinutes() + d.getSeconds() / 60) / 30) * 30, 0, 0);
  return d;
}
// 选的钟点取下一次出现：今天已经过了，就是明天。
function nextAt(hour, minute) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
const range = (from, to, step, text = String) =>
  Array.from({ length: (to - from) / step + 1 }, (_, i) => ({
    value: from + i * step,
    text: text(from + i * step),
  }));
function chooseTime() {
  startAt = nextAt(hours.value, minutes.value);
  paint();
}
let ac,
  master,
  tap,
  last = -1;
function prepareSound() {
  if (busy || snapshot?.state?.active || !window.AudioContext) return;
  if (!ac) {
    ac = new AudioContext({ latencyHint: 'interactive' });
    master = ac.createGain();
    master.connect(ac.destination);
    // 用短泛音留下清亮的触点，较低的共鸣稍晚消失，快速连拨时减弱敲击感。
    tap = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.023), ac.sampleRate);
    const data = tap.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const t = i / ac.sampleRate,
        T = 2 * Math.PI * t;
      const body = 0.87 * Math.sin(T * 1230) * Math.exp(-t * 230);
      const edge =
        0.57 * Math.sin(T * 2215) * Math.exp(-t * 420) +
        0.24 * Math.sin(T * 3560) * Math.exp(-t * 820);
      data[i] = (body + edge) * (1 - Math.exp(-t * 8900)) * (1 - i / (data.length - 1));
    }
  }
  if (ac.state === 'suspended') ac.resume().catch(() => {});
}
function tick(pitch) {
  if (busy || snapshot?.state?.active || !ac || ac.state !== 'running') return;
  const now = ac.currentTime,
    dt = now - last;
  if (dt < 0.026) return;
  last = now;
  const hit = ac.createBufferSource(),
    gain = ac.createGain();
  hit.buffer = tap;
  hit.playbackRate.value = pitch;
  gain.gain.value = 0.063 * Math.min(1, 0.4 + dt * 4.5);
  hit.connect(gain).connect(master);
  hit.start();
}

const dials = ['schedule', 'silence'].map((id) => ({
  dial: $(id),
  clip: $(id).parentElement,
  fold: $(id + '-fold'),
}));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// 弹窗高度随内容变化，不能用它自身的高度判断是否要给录制按钮腾地方。
$('dials').classList.toggle('compact', screen.availHeight < 640);
function finishFolds() {
  for (const { clip } of dials) {
    for (const motion of clip.getAnimations()) motion.finish();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) finishFolds();
});
reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) finishFolds();
});
function expand(id, event) {
  for (const wheel of [minutes, hours, silence]) wheel.land();
  const animate = event?.detail > 0 && !reducedMotion.matches && !document.hidden;
  // 反向时从眼前的高度接手。两行同帧同速，让下方的录制按钮保持稳定。
  const heights = animate && dials.map(({ clip }) => clip.getBoundingClientRect().height);
  for (const { dial, clip, fold } of dials) {
    for (const motion of clip.getAnimations()) {
      motion.onfinish = null;
      motion.cancel();
    }
    const open = dial.id === id;
    fold.setAttribute('aria-expanded', String(open));
    if (!open && dial.contains(document.activeElement)) fold.focus({ preventScroll: true });
    dial.inert = !open;
    if (open || !animate) dial.hidden = !open;
  }
  if (!animate) {
    // 仅结束本次翻转，保留下次移入时的箭头过渡。
    for (const { fold } of dials) {
      for (const motion of fold.getAnimations({ subtree: true })) {
        if (motion.transitionProperty === 'transform') motion.finish();
      }
    }
  } else {
    const targets = dials.map(({ clip }) => clip.getBoundingClientRect().height);
    dials.forEach(({ dial, clip }, i) => {
      if (heights[i] === targets[i]) {
        dial.hidden = dial.inert;
        return;
      }
      const motion = clip.animate(
        { height: [heights[i] + 'px', targets[i] + 'px'] },
        { duration: 180, easing: 'ease-out' },
      );
      motion.onfinish = () => {
        if (dial.inert) dial.hidden = true;
      };
    });
  }
  if (id) prepareSound();
}
for (const { dial, fold } of dials) {
  fold.addEventListener('click', (event) =>
    expand(fold.getAttribute('aria-expanded') === 'true' ? null : dial.id, event),
  );
}
const hours = new Wheel($('schedule-hour'), {
  onTick: () => tick(0.93),
  label: t('定时开始，时', 'Start hour'),
  options: range(0, 23, 1, two),
  onChange: chooseTime,
});
const minutes = new Wheel($('schedule-minute'), {
  onTick: () => tick(1.02),
  label: t('定时开始，分', 'Start minute'),
  options: range(0, 55, 5, two),
  onChange: chooseTime,
  // 分钟从 55 转到 00，小时跟着进一格；往回转就退一格。
  onTurn: (turns) => hours.spin(turns, { instant: true, silent: true }),
});
// 停下后再保存：转动时会连续经过几档。
function saveSilence(value) {
  pendingSilence = value;
  if (value) localStorage.setItem('silenceMinutes', String(value));
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(async () => {
    try {
      await request('silence-setting', { minutes: value });
      actionError = '';
    } catch (error) {
      actionError = error.message;
    } finally {
      if (pendingSilence === value) pendingSilence = null;
      refresh();
    }
  }, 300);
  paint();
}
const silence = new Wheel($('silence-minutes'), {
  onTick: () => tick(0.98),
  label: t('无声停止，分钟', 'Silence stop minutes'),
  options: SILENCE_OPTIONS.filter(Boolean).map((m) => ({ value: m, text: String(m) })),
  onChange: saveSilence,
});
// 关掉时滚筒停在上次用的分钟数，再勾上就是它。
silence.set(Number(localStorage.getItem('silenceMinutes')) || 20);
const webLevel = createChannel('level'),
  micLevel = createChannel('microphone-level');
// 月光只在录制时才准备；没好、画不了或中途丢了，都用声柱，录音不受影响。
let moon = null,
  moonAsked = false;
async function prepareMoon() {
  if (moonAsked) return;
  moonAsked = true;
  try {
    moon = await createMoon($('moon'), {
      onLost: () => {
        moon = null;
        paint();
      },
    });
  } catch {
    moon = null;
  }
  if (!moon) return;
  moon.history(light.levels);
  paint();
}
let light = { id: null, levels: [], readAt: 0 };
// 面板关着时录音进程一直在记；打开后先取全部，之后只取新增的。
async function readLight(id) {
  if (light.id === id && Date.now() - light.readAt < LIGHT_STEP_MS) return;
  if (light.id !== id) light = { id, levels: [], readAt: 0 };
  light.readAt = Date.now();
  try {
    const next = await request('light', { target: 'offscreen', from: light.levels.length });
    if (next.id !== id || light.id !== id) return;
    light.levels = [...light.levels.slice(0, next.from), ...next.levels];
    moon?.history(light.levels);
  } catch {
    // 只影响画面。下一轮再取。
  }
}
function paintLevels(state = {}) {
  const active = state.active && state.phase === 'recording';
  moon?.level(active ? state.levelDb : null);
  webLevel(active ? (state.microphone ? state.roomLevelDb : state.levelDb) : null);
  micLevel(active && state.microphone && !state.microphoneMuted ? state.microphoneLevelDb : null);
}
// 录完的一场。在这个面板里停的，马上看到；自己停的、关过浏览器的，下次打开时看到一次。
let watched = null,
  finished = null,
  closed = null;
function findFinished(state, latest) {
  if (state.active) {
    watched = state.id || null;
    return null;
  }
  if (!latest?.bytes || latest.id === closed || latest.state === 'legacy') return null;
  if (latest.id === finished || latest.id === watched) return latest.id;
  const unseen =
    latest.light &&
    latest.endedAt > Date.now() - 24 * 3600_000 &&
    localStorage.getItem('seen') !== latest.id &&
    // 误关网页也算：人没点过停止，不知道录音还在不在。
    (latest.stopReason !== 'user' || latest.state === 'interrupted');
  return unseen ? latest.id : null;
}
function paintFinished(session) {
  const label = statusLabel(session),
    done = session.exportState === 'complete',
    failed = session.exportState === 'interrupted',
    cut = session.state !== 'ready';
  const text = done
    ? cut
      ? t('已保存，录到中断前', 'Saved up to interruption')
      : t('已保存', 'Saved')
    : failed
      ? label
      : t('保存中', 'Saving');
  // 只在变化时写，读屏才不会每秒念一遍。
  if ($('saved-state').textContent !== text) $('saved-state').textContent = text;
  $('saved-state').dataset.tone = done ? '' : failed ? 'warning' : 'idle';
  $('saved-title').textContent = session.title || t('网页录音', 'Tab recording');
  $('saved-open').textContent = failed
    ? t('重新保存', 'Save again')
    : t('打开文件夹', 'Open folder');
  $('saved-open').dataset.action = failed ? 'export' : 'show';
  $('saved-open').disabled = busy || !(done || failed);
  $('saved-again').disabled = busy;
}
function paintSilence(state) {
  const limit = state.silenceStopMinutes;
  const visible = !!(state.active && limit && state.phase !== 'stopping');
  $('silence-status').hidden = !visible;
  if (!visible) return;
  const remaining = state.silenceRemainingMs;
  const waiting = state.phase === 'waiting';
  const counting =
    !waiting && state.silenceMonitoring && Number.isFinite(remaining) && remaining < limit * 60000;
  $('silence-status').toggleAttribute('data-counting', counting);
  $('quiet-label').textContent = counting
    ? t('距自动停止', 'Auto-stop in')
    : t('无声停止', 'Silence stop');
  const listening = !waiting && state.silenceWaitingForSound;
  $('quiet-time').toggleAttribute('data-listening', !!listening);
  if (listening) {
    $('quiet-time').textContent = t('等待声音', 'Waiting for sound');
    return;
  }
  $('quiet-time').textContent = counting
    ? duration(Math.ceil(remaining / 1000) * 1000).slice(3)
    : !waiting && !state.silenceMonitoring && !state.silenceWaitingForSound
      ? t('电平待确认', 'Checking level')
      : limit + t(' 分钟', ' min');
}
function paint() {
  const state = snapshot?.state || {},
    latest = snapshot?.recent?.[0],
    waiting = !!state.active && state.phase === 'waiting',
    recording = !!state.active && !waiting,
    capturable = isCapturableUrl(tab?.url);
  document.body.dataset.recording = String(recording);
  document.body.dataset.waiting = String(waiting);
  const newly = finished;
  finished = snapshot ? findFinished(state, latest) : finished;
  const view = finished ? latest || null : null;
  document.body.toggleAttribute('data-saved', !!view);
  const running = recording && state.phase === 'recording';
  document.body.toggleAttribute('data-running', running);
  const scene = !!moon && (recording || !!view);
  document.body.toggleAttribute('data-moon', scene);
  $('moon').hidden = !scene;
  if (recording) {
    prepareMoon();
    moon?.show(state.startedAt);
    if (!running) moon?.hold();
  } else if (view) {
    prepareMoon();
    moon?.settle({
      startedAt: view.startedAt,
      endedAt: view.endedAt || view.lastCommittedAt || Date.now(),
      light: unpackLight(view.light || ''),
    });
    paintFinished(view);
    if (newly !== view.id) localStorage.setItem('seen', view.id);
  } else moon?.hide();
  // 计时始终留在录制区。只有预约与保存需要在它旁边显示状态。
  const status = $('status').parentElement;
  const anchor = state.active ? $('elapsed') : $('file').parentElement;
  if (status.nextElementSibling !== anchor) anchor.before(status);
  if (master) master.gain.value = busy || state.active ? 0 : 1;
  const [label, tone] = !snapshot
    ? [t('未连接', 'Disconnected'), 'warning']
    : waiting
      ? [clock(state.startAt) + t(' 开始', ' start'), 'waiting']
      : recording
        ? state.phase === 'stopping'
          ? [t('保存中', 'Saving'), 'idle']
          : [t('录制中', 'Recording'), state.issue ? 'warning' : 'recording']
        : capturable || view
          ? ['', '']
          : [t('不支持此页', 'Unsupported page'), 'idle'];
  if ($('status').textContent !== label) $('status').textContent = label;
  $('state-dot').dataset.tone = tone;
  $('status').parentElement.hidden = !label;
  $('elapsed').textContent = duration(
    waiting
      ? state.startAt - Date.now()
      : recording
        ? Date.now() - state.startedAt
        : view
          ? (view.endedAt || view.lastCommittedAt || view.startedAt) - view.startedAt
          : 0,
  );
  $('elapsed').setAttribute(
    'aria-label',
    waiting ? t('距开始', 'Starts in') : t('录制时长', 'Duration'),
  );
  $('inputs').hidden = !recording;
  $('mic-setting').hidden = !!state.active;
  $('mic-channel').hidden = !state.microphone;
  // 每秒的状态刷新不重复追加电平样本。
  if (!recording || state.phase === 'stopping') paintLevels();
  // 选好的时间过了就取消勾选；没选时滚筒跟着时钟走到下一个半点。
  if (startAt && startAt <= Date.now()) startAt = 0;
  if (!startAt && !hours.moving && !minutes.moving) {
    const next = suggested();
    hours.set(next.getHours());
    minutes.set(next.getMinutes());
  }
  const scheduled = !state.active && startAt;
  $('record').disabled =
    busy ||
    !snapshot ||
    state.starting ||
    state.phase === 'stopping' ||
    (!state.active && !capturable);
  $('record').dataset.kind = waiting
    ? 'cancel'
    : recording
      ? 'stop'
      : scheduled
        ? 'schedule'
        : 'record';
  $('record-label').textContent = waiting
    ? t('取消', 'Cancel')
    : recording
      ? t('停止', 'Stop')
      : scheduled
        ? t('预约 ', 'Schedule ') + clock(startAt)
        : t('录制', 'Record');
  $('monitor').disabled = busy || !snapshot;
  $('monitor').checked =
    switches.get('monitor')?.on ?? (state.active ? !!state.monitor : !!snapshot?.monitor);
  $('microphone').disabled = busy || !snapshot || state.active || state.starting;
  $('microphone').checked = state.active
    ? !!state.microphone
    : (switches.get('microphone')?.on ?? !!snapshot?.microphone);
  // 两个滚筒是开始前的选择；开始后收起，只留无声停止的进度。
  $('live').hidden = !state.active && !view;
  if (state.active && !$('dials').hidden) expand(null);
  $('dials').hidden = !!state.active || !!view;
  $('options').hidden = $('record').hidden = !!view;
  $('saved').hidden = !view;
  $('schedule-value').textContent = two(hours.value) + ':' + two(minutes.value);
  $('schedule-fold').disabled = busy || !snapshot || !capturable;
  $('silence-fold').disabled = busy || !snapshot;
  const noSchedule = busy || !snapshot || !capturable;
  $('schedule-on').disabled = noSchedule;
  $('schedule-on').checked = !!startAt;
  $('schedule').toggleAttribute('data-on', !!startAt);
  hours.setDisabled(noSchedule);
  minutes.setDisabled(noSchedule);
  const quietLimit = pendingSilence ?? snapshot?.silenceStopMinutes ?? 0;
  $('silence-on').disabled = busy || !snapshot;
  $('silence-on').checked = !!quietLimit;
  $('silence').toggleAttribute('data-on', !!quietLimit);
  silence.setDisabled(busy || !snapshot);
  if (pendingSilence === null && quietLimit) silence.set(quietLimit);
  $('silence-value').textContent = silence.value + t(' 分钟', ' min');
  $('silence-fold').setAttribute(
    'aria-label',
    t('无声停止，' + silence.value + ' 分钟', 'Silence stop, ' + silence.value + ' min'),
  );
  const stopAfter = state.silenceStopMinutes;
  paintSilence(state);
  const latestLabel = latest ? statusLabel(latest) : '';
  $('file-state').textContent = latest ? latestLabel : t('暂无录音', 'No recordings');
  $('file').toggleAttribute(
    'data-alert',
    !!latest &&
      [
        t('保存失败', 'Save failed'),
        t('中断 · 待保存', 'Stopped · Unsaved'),
        t('待保存', 'Unsaved'),
      ].includes(latestLabel),
  );
  const stale =
    recording && state.committedAt && Date.now() - state.committedAt > 20000
      ? t('写入延迟，备份状态待确认', 'Write delayed; backup status unconfirmed')
      : '';
  const quiet =
    recording &&
    (!stopAfter || state.silenceWaitingForSound) &&
    state.levelDb != null &&
    Date.now() - (state.lastSoundAt || state.startedAt) > 30000
      ? state.microphone
        ? t(
            '尚未检测到声音，请检查麦克风与网页音量',
            'No sound detected yet. Check mic and tab volume.',
          )
        : t('尚未检测到声音，请检查网页音量', 'No sound detected yet. Check tab volume.')
      : '';
  const unmetered =
    recording && state.levelDb == null && Date.now() - state.startedAt > 30000
      ? t('声音电平未确认，录音继续', 'Level unavailable; recording continues')
      : '';
  const other =
    state.active && tab?.id !== state.tabId
      ? (waiting ? t('已预约：', 'Scheduled: ') : t('正在录制：', 'Recording: ')) +
        (state.title || t('另一标签页', 'another tab'))
      : '';
  const mutedMic =
    recording && state.microphoneMuted
      ? t('麦克风输入暂时中断，请检查设备', 'Microphone input paused. Check your device.')
      : '';
  const lost =
    !state.active && watched && latest?.id === watched && !latest.bytes
      ? t(
          '这次没有录到声音，请检查网页音量后再录',
          'No audio captured. Check tab volume and retry.',
        )
      : '';
  const unsaved = view?.exportError
    ? friendlyIssue(view.exportError) +
      (view.retryAt ? t('，稍后自动再试', ' Retrying automatically.') : '')
    : '';
  const message = trMsg(
    actionError ||
      connectionError ||
      unsaved ||
      lost ||
      state.issue ||
      (!state.active && (snapshot?.alert || snapshot?.scheduleIssue)) ||
      mutedMic ||
      stale ||
      quiet ||
      unmetered ||
      other,
  );
  $('notice').hidden = !message;
  $('notice').textContent = message;
  // 另一标签页在录或在等，只是告知，不是故障。
  $('notice').dataset.tone = message && message === other ? 'info' : '';
}
async function refresh() {
  if (loading) return;
  loading = true;
  // 写入前发出的状态查询可能晚到，只有写入后发出的查询才能接管开关。
  const saved = [...switches].filter(([, change]) => change.saved);
  try {
    snapshot = await request('status');
    for (const [id, change] of saved) {
      if (switches.get(id) === change) switches.delete(id);
    }
    connectionError = '';
  } catch (error) {
    snapshot = null;
    connectionError = error.message;
  } finally {
    loading = false;
    paint();
  }
}
async function act(operation) {
  if (busy) return;
  busy = true;
  if (master) master.gain.value = 0;
  actionError = '';
  paint();
  try {
    await operation();
  } catch (error) {
    actionError = error.message;
  } finally {
    busy = false;
    await refresh();
  }
}
$('record').addEventListener('click', () =>
  act(async () => {
    if (snapshot?.state?.active) return request('stop');
    // 滚筒还在滑就先停到位，按下的是看到的那个时间。
    for (const wheel of [minutes, hours, silence]) wheel.land();
    // 刚切换麦克风就按录制时，等设置确认再启动，避免按旧输入录音。
    const changes = [...switches.values()].map((change) => change.done);
    if (changes.length && !(await Promise.all(changes)).every(Boolean)) return;
    // 刚改的无声停止还没存下时先存，录制开始后就不能改了。
    if (pendingSilence !== null) {
      clearTimeout(silenceTimer);
      await request('silence-setting', { minutes: pendingSilence });
      pendingSilence = null;
    }
    await request('start', { tabId: tab?.id, startAt });
    // 预约用掉了这次选择；下次打开从不定时开始。
    startAt = 0;
  }),
);
$('saved-open').addEventListener('click', () => {
  const id = finished;
  act(() => request($('saved-open').dataset.action, { sessionId: id }));
});
$('saved-again').addEventListener('click', () => {
  closed = finished;
  actionError = '';
  paint();
  $('record').focus({ preventScroll: true });
});
$('schedule-on').addEventListener('click', (event) => {
  if ($('schedule-on').checked) {
    expand('schedule', event);
    return chooseTime();
  }
  minutes.land();
  hours.land();
  startAt = 0;
  paint();
});
$('silence-on').addEventListener('click', (event) => {
  silence.land();
  if ($('silence-on').checked) expand('silence', event);
  saveSilence($('silence-on').checked ? silence.value : 0);
});
async function saveSwitch(id, change, previous) {
  try {
    if (previous) await previous.done;
    if (switches.get(id) !== change) return false;
    const { on } = change;
    if (
      id === 'microphone' &&
      on &&
      (!snapshot?.microphoneConfigured ||
        (await navigator.permissions.query({ name: 'microphone' })).state !== 'granted')
    ) {
      if (switches.get(id) === change) {
        change.on = false;
        paint();
        await request('open-microphone');
      }
      return false;
    }
    if (switches.get(id) !== change) return false;
    await request(id, { on });
    // 连点时下一次写入若失败，应回到最近一次已保存的值。
    if (snapshot) {
      snapshot[id] = on;
      if (id === 'monitor' && snapshot.state.active) snapshot.state.monitor = on;
    }
    change.saved = true;
    return true;
  } catch (error) {
    if (switches.get(id) === change) actionError = error.message;
    return false;
  } finally {
    if (switches.get(id) === change && !change.saved) {
      switches.delete(id);
      paint();
      refresh();
    }
  }
}
for (const id of ['monitor', 'microphone']) {
  $(id).addEventListener('change', () => {
    actionError = '';
    const previous = switches.get(id);
    const change = { on: $(id).checked, saved: false };
    switches.set(id, change);
    change.done = saveSwitch(id, change, previous);
    if (!$('notice').hidden) paint();
  });
}
$('microphone-settings').addEventListener('click', () => act(() => request('open-microphone')));
$('file').addEventListener('click', () => act(() => request('open-library')));
try {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
} catch (error) {
  actionError = error.message;
}
await refresh();
if (snapshot?.state?.active) readLight(snapshot.state.id);
const timer = setInterval(refresh, 1000);
let readingLevels = false;
const meterTimer = setInterval(async () => {
  if (readingLevels || document.hidden || !snapshot?.state?.active) return;
  readingLevels = true;
  const sessionId = snapshot.state.id;
  try {
    // 只读实时内存，避免按电平刷新频率重复对账数据库和下载状态。
    const state = await request('status', { target: 'offscreen' });
    if (snapshot?.state?.active && snapshot.state.id === sessionId) {
      if (state.id === sessionId && state.phase === snapshot.state.phase) {
        paintLevels(state);
        paintSilence(state);
        readLight(sessionId);
      }
    }
  } catch {
    paintLevels();
  } finally {
    readingLevels = false;
  }
}, 250);
window.addEventListener(
  'pagehide',
  () => {
    clearInterval(timer);
    clearInterval(meterTimer);
  },
  { once: true },
);
