import { $, request, duration, statusLabel } from './ui.js';
import { isCapturableUrl } from './sites.js';
import { SILENCE_OPTIONS } from './silence.js';
import { Wheel } from './wheel.js';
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
// 今天的时间只写钟点；跨过午夜写「明天」，不让用户自己推算。
function clock(time, now = Date.now()) {
  const d = new Date(time);
  const hm = two(d.getHours()) + ':' + two(d.getMinutes());
  return d.toDateString() === new Date(now).toDateString() ? hm : '明天 ' + hm;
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
const hours = new Wheel($('schedule-hour'), {
  label: '定时开始，时',
  options: range(0, 23, 1, two),
  onChange: chooseTime,
});
const minutes = new Wheel($('schedule-minute'), {
  label: '定时开始，分',
  options: range(0, 55, 5, two),
  onChange: chooseTime,
  // 分钟从 55 转到 00，小时跟着进一格；往回转就退一格。
  onTurn: (turns) => hours.spin(turns),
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
  label: '无声停止，分钟',
  options: SILENCE_OPTIONS.filter(Boolean).map((m) => ({ value: m, text: String(m) })),
  onChange: saveSilence,
});
// 关掉时滚筒停在上次用的分钟数，再勾上就是它。
silence.set(Number(localStorage.getItem('silenceMinutes')) || 20);
// 保留原生电平语义，只对可见填充做合成层过渡。界面不用悬停提示。
const meters = new Map();
for (const id of ['level', 'room-level', 'microphone-level']) {
  const meter = $(id),
    track = document.createElement('div'),
    fill = document.createElement('div');
  track.className = 'meter-track';
  track.dataset.meter = id;
  fill.className = 'meter-fill';
  fill.setAttribute('aria-hidden', 'true');
  meter.before(track);
  track.append(meter, fill);
  meters.set(id, { meter, track, fill });
}
function setLevel(id, value) {
  const { meter, track, fill } = meters.get(id);
  const valid = Number.isFinite(value);
  const db = valid ? Math.max(-100, Math.min(0, value)) : -100;
  meter.value = db;
  meter.setAttribute('aria-valuetext', valid ? db.toFixed(1) + ' dB' : '电平未确认');
  track.dataset.valid = String(valid);
  fill.style.transform = `scaleX(${(db + 100) / 100})`;
  fill.style.background = db > -6 ? 'var(--warning)' : 'var(--ok)';
}
function paintLevels(state = {}) {
  const active = state.active && state.phase === 'recording';
  setLevel('level', active ? state.levelDb : null);
  setLevel('room-level', active ? state.roomLevelDb : null);
  setLevel('microphone-level', active && state.microphone ? state.microphoneLevelDb : null);
}
function paint() {
  const state = snapshot?.state || {},
    latest = snapshot?.recent?.[0],
    waiting = !!state.active && state.phase === 'waiting',
    recording = !!state.active && !waiting,
    capturable = isCapturableUrl(tab?.url);
  document.body.dataset.recording = String(recording);
  document.body.dataset.waiting = String(waiting);
  // 右上角只在有事要说时出现：录制中、等待开始、保存中、此页不支持、连接问题。
  const [label, tone] = !snapshot
    ? ['未连接', 'warning']
    : waiting
      ? [clock(state.startAt) + ' 开始', 'waiting']
      : recording
        ? state.phase === 'stopping'
          ? ['保存中', 'idle']
          : ['录制中', state.issue ? 'warning' : 'recording']
        : capturable
          ? ['', '']
          : ['不支持此页', 'idle'];
  $('status').textContent = label;
  $('state-dot').dataset.tone = tone;
  $('status').parentElement.hidden = !label;
  $('elapsed').textContent = duration(
    waiting ? state.startAt - Date.now() : recording ? Date.now() - state.startedAt : 0,
  );
  $('elapsed').setAttribute('aria-label', waiting ? '距开始' : '录制时长');
  // 等待中还没有声音可显示；开着麦克风时下面已有网页、麦克风两条，不再重复总电平。
  meters.get('level').track.hidden = waiting || (recording && !!state.microphone);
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
    ? '取消'
    : recording
      ? '停止'
      : scheduled
        ? '预约 ' + clock(startAt)
        : '录制';
  $('monitor').disabled = busy || !snapshot;
  $('monitor').checked = state.active ? !!state.monitor : !!snapshot?.monitor;
  $('microphone').disabled = busy || !snapshot || state.active || state.starting;
  $('microphone').checked = state.active ? !!state.microphone : !!snapshot?.microphone;
  // 两个滚筒是开始前的选择；开始后收起，只留无声停止的进度。
  $('dials').hidden = !!state.active;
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
  const stopAfter = state.silenceStopMinutes;
  const silenceText =
    !state.active || !stopAfter || state.phase === 'stopping'
      ? ''
      : waiting
        ? '无声停止 · ' + stopAfter + ' 分钟'
        : state.silenceMonitoring
          ? '距自动停止 ' + duration(state.silenceRemainingMs)
          : state.silenceWaitingForSound
            ? '无声停止 · ' + stopAfter + ' 分钟 · 等待声音'
            : '无声停止 · 电平待确认';
  $('silence-status').hidden = !silenceText;
  $('silence-status').textContent = silenceText;
  $('microphone-source').hidden = !$('microphone').checked;
  // 只写设备名，放在「麦克风」开关下面，点一下去设置页换设备。
  $('microphone-source').textContent = recording
    ? state.microphoneLabel || '名称未提供'
    : snapshot?.microphoneConfigured
      ? snapshot.microphoneDeviceLabel || '已选设备'
      : '待选择';
  $('microphone-source').title = $('microphone-source').textContent;
  $('inputs').hidden = !recording || !state.microphone;
  paintLevels(state);
  $('file-label').textContent = '录音库';
  $('file-state').textContent = latest ? statusLabel(latest) : '暂无录音';
  $('file').dataset.complete = String(latest?.exportState === 'complete');
  const stale =
    recording && state.committedAt && Date.now() - state.committedAt > 20000
      ? '写入延迟，备份状态待确认'
      : '';
  const quiet =
    recording &&
    !stopAfter &&
    state.levelDb != null &&
    Date.now() - (state.lastSoundAt || state.startedAt) > 30000
      ? state.microphone
        ? '尚未检测到声音，请检查麦克风与网页音量'
        : '尚未检测到声音，请检查网页音量'
      : '';
  const unmetered =
    recording && state.levelDb == null && Date.now() - state.startedAt > 30000
      ? '声音电平未确认，录音继续'
      : '';
  const other =
    state.active && tab?.id !== state.tabId
      ? (waiting ? '已预约：' : '正在录制：') + (state.title || '另一标签页')
      : '';
  const mutedMic = recording && state.microphoneMuted ? '麦克风输入暂时中断，请检查设备' : '';
  const message =
    actionError ||
    connectionError ||
    state.issue ||
    (!state.active && (snapshot?.alert || snapshot?.scheduleIssue)) ||
    mutedMic ||
    stale ||
    quiet ||
    unmetered ||
    other;
  $('notice').hidden = !message;
  $('notice').textContent = message;
  // 另一标签页在录或在等，只是告知，不是故障。
  $('notice').dataset.tone = message && message === other ? 'info' : '';
}
async function refresh() {
  if (loading) return;
  loading = true;
  try {
    snapshot = await request('status');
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
$('schedule-on').addEventListener('change', () => {
  if ($('schedule-on').checked) return chooseTime();
  startAt = 0;
  paint();
});
$('silence-on').addEventListener('change', () =>
  saveSilence($('silence-on').checked ? silence.value : 0),
);
$('monitor').addEventListener('change', () => {
  const on = $('monitor').checked;
  act(() => request('monitor', { on }));
});
$('microphone').addEventListener('change', () => {
  const on = $('microphone').checked;
  act(async () => {
    if (
      on &&
      (!snapshot?.microphoneConfigured ||
        (await navigator.permissions.query({ name: 'microphone' })).state !== 'granted')
    ) {
      await request('open-microphone');
      return;
    }
    await request('microphone', { on });
  });
});
$('microphone-settings').addEventListener('click', () => act(() => request('open-microphone')));
$('microphone-source').addEventListener('click', () => act(() => request('open-microphone')));
$('file').addEventListener('click', () => act(() => request('open-library')));
try {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
} catch (error) {
  actionError = error.message;
}
await refresh();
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
      snapshot.state = state;
      paintLevels(state);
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
