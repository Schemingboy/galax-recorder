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
  silenceTimer = 0;
const QUARTER = 15 * 60_000;
const two = (n) => String(n).padStart(2, '0');
// 今天的时间只写钟点；跨过午夜写「明天」，不让用户自己推算。
function clock(time, now = Date.now()) {
  const d = new Date(time);
  const hm = two(d.getHours()) + ':' + two(d.getMinutes());
  return d.toDateString() === new Date(now).toDateString() ? hm : '明天 ' + hm;
}
// 定时开始：关，或未来约 12 小时内每 15 分钟一档（至少留 1 分钟准备）。
function scheduleOptions(now = Date.now()) {
  const first = Math.ceil((now + 60_000) / QUARTER) * QUARTER;
  return [
    { value: 0, text: '关' },
    ...Array.from({ length: 47 }, (_, i) => ({
      value: first + i * QUARTER,
      text: clock(first + i * QUARTER, now),
    })),
  ];
}
const silenceOptions = SILENCE_OPTIONS.map((m) => ({ value: m, text: m ? m + ' 分钟' : '关' }));
const schedule = new Wheel($('schedule'), { label: '定时开始', onChange: () => paint() });
const silence = new Wheel($('silence'), {
  label: '无声停止',
  onChange(minutes) {
    // 拖动时会连续经过几档，停下后再保存。
    pendingSilence = minutes;
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(async () => {
      try {
        await request('silence-setting', { minutes });
        actionError = '';
      } catch (error) {
        actionError = error.message;
      } finally {
        if (pendingSilence === minutes) pendingSilence = null;
        refresh();
      }
    }, 300);
  },
});
schedule.setOptions(scheduleOptions(), 0);
silence.setOptions(silenceOptions, 0);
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
  // 定时选项随时间推移刷新；已过去的预约时间回到「关」。
  if (!state.active) schedule.setOptions(scheduleOptions(), schedule.value);
  const scheduled = !state.active && schedule.value;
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
        ? '预约 ' + clock(schedule.value)
        : '录制';
  $('monitor').disabled = busy || !snapshot;
  $('monitor').checked = state.active ? !!state.monitor : !!snapshot?.monitor;
  $('microphone').disabled = busy || !snapshot || state.active || state.starting;
  $('microphone').checked = state.active ? !!state.microphone : !!snapshot?.microphone;
  // 两个轮盘是开始前的选择；开始后收起，只留无声停止的进度。
  $('dials').hidden = !!state.active;
  schedule.setDisabled(busy || !snapshot || !capturable);
  silence.setDisabled(busy || !snapshot);
  if (pendingSilence === null)
    silence.setOptions(silenceOptions, snapshot?.silenceStopMinutes ?? 0);
  const minutes = state.silenceStopMinutes;
  const silenceText =
    !state.active || !minutes || state.phase === 'stopping'
      ? ''
      : waiting
        ? '无声停止 · ' + minutes + ' 分钟'
        : state.silenceMonitoring
          ? '距自动停止 ' + duration(state.silenceRemainingMs)
          : state.silenceWaitingForSound
            ? '无声停止 · ' + minutes + ' 分钟 · 等待声音'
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
    !minutes &&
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
    (!state.active && snapshot?.scheduleIssue) ||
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
    await request('start', { tabId: tab?.id, startAt: schedule.value || 0 });
    // 预约用掉了这次选择；下次打开从「关」开始。
    schedule.select(0, false);
  }),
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
