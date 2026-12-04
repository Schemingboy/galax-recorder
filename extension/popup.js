import { $, request, size, duration, statusLabel, localDate } from './ui.js';
import { isRoomUrl as isRoom } from './sites.js';
let snapshot = null,
  tab = null,
  busy = false,
  loading = false,
  actionError = '',
  connectionError = '';
// 保留原生电平语义，只对可见填充做合成层过渡。
const meters = new Map();
for (const [id, description] of [
  ['level', '音量响度'],
  ['room-level', '房间录入音量'],
  ['microphone-level', '麦克风录入音量'],
]) {
  const meter = $(id),
    track = document.createElement('div'),
    fill = document.createElement('div'),
    tip = document.createElement('div');
  track.className = 'meter-track';
  track.dataset.meter = id;
  track.tabIndex = 0;
  track.setAttribute('role', 'group');
  track.setAttribute('aria-label', meter.getAttribute('aria-label'));
  track.setAttribute('aria-describedby', id + '-tip');
  fill.className = 'meter-fill';
  fill.setAttribute('aria-hidden', 'true');
  tip.className = 'meter-tip';
  tip.id = id + '-tip';
  tip.setAttribute('role', 'tooltip');
  tip.textContent = description;
  meter.before(track);
  track.append(meter, fill, tip);
  meter.removeAttribute('title');
  track.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') track.dataset.dismissed = 'true';
  });
  for (const event of ['pointerleave', 'blur'])
    track.addEventListener(event, () => delete track.dataset.dismissed);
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
  $('db').textContent =
    active && Number.isFinite(state.levelDb) ? state.levelDb.toFixed(1) + ' dB' : '—';
}
function paint() {
  const state = snapshot?.state || {},
    latest = snapshot?.recent?.[0],
    active = !!state.active;
  document.body.dataset.recording = String(active);
  $('connection').dataset.ready = String(!!snapshot);
  $('connection-label').textContent = snapshot ? '已连接' : '未连接';
  $('status').textContent = busy
    ? '处理中'
    : active
      ? state.phase === 'stopping'
        ? '收尾中'
        : state.issue
          ? '录制异常'
          : '录制中'
      : isRoom(tab?.url)
        ? '就绪'
        : '未选中房间';
  $('elapsed').textContent = duration(active ? Date.now() - state.startedAt : 0);
  $('record').disabled =
    busy ||
    !snapshot ||
    state.starting ||
    state.phase === 'stopping' ||
    (!active && !isRoom(tab?.url));
  $('record-label').textContent = active ? '停止' : '录制';
  $('monitor').disabled = busy || !snapshot;
  $('monitor').checked = active ? !!state.monitor : !!snapshot?.monitor;
  $('microphone').disabled = busy || !snapshot || active || state.starting;
  $('microphone').checked = active ? !!state.microphone : !!snapshot?.microphone;
  $('silence-stop').disabled = busy || !snapshot || active || state.starting;
  $('silence-stop').value = String(
    active ? state.silenceStopMinutes || 0 : snapshot?.silenceStopMinutes || 0,
  );
  $('silence-status').hidden = !active || !state.silenceStopMinutes || state.phase === 'stopping';
  $('silence-status').textContent = state.silenceMonitoring
    ? '距自动停止 ' + duration(state.silenceRemainingMs)
    : '无声停录 · 电平待确认';
  $('microphone-source').hidden = !$('microphone').checked;
  $('microphone-source').textContent =
    '麦克风 · ' +
    (active
      ? state.microphoneLabel || '名称未提供'
      : snapshot?.microphoneConfigured
        ? snapshot.microphoneDeviceLabel || '已选设备'
        : '待选择');
  $('microphone-source').title = $('microphone-source').textContent;
  $('inputs').hidden = !active || !state.microphone;
  $('source').textContent = active ? state.title || '房间' : tab?.title || '—';
  $('source').title = active ? state.title || '' : tab?.title || '';
  $('size').textContent = size(active ? state.bytes : latest?.bytes);
  $('committed').textContent = active
    ? state.committedAt
      ? Math.max(0, Math.floor((Date.now() - state.committedAt) / 1000)) + ' 秒前'
      : '等待首片'
    : '—';
  paintLevels(state);
  $('file-label').textContent = '录音库';
  $('file-state').textContent = latest ? statusLabel(latest) : '暂无录音';
  $('file').dataset.complete = String(latest?.exportState === 'complete');
  $('file').title = latest
    ? localDate(latest.startedAt) + ' · ' + statusLabel(latest)
    : '打开录音库';
  const stale =
    active && state.committedAt && Date.now() - state.committedAt > 20000
      ? '写入延迟，暂存状态待确认'
      : '';
  const quiet =
    active &&
    !state.silenceStopMinutes &&
    state.levelDb != null &&
    Date.now() - (state.lastSoundAt || state.startedAt) > 30000
      ? state.microphone
        ? '尚未检测到声音，请检查麦克风与房间音量'
        : '尚未检测到声音，请检查房间音量'
      : '';
  const unmetered =
    active && state.levelDb == null && Date.now() - state.startedAt > 30000
      ? '声音电平未确认，录音继续'
      : '';
  const other =
    active && tab?.id !== state.tabId ? '正在录制：' + (state.title || '另一标签页') : '';
  const mutedMic = active && state.microphoneMuted ? '麦克风输入暂时中断，请检查设备' : '';
  const message =
    actionError ||
    connectionError ||
    state.issue ||
    mutedMic ||
    stale ||
    quiet ||
    unmetered ||
    other;
  $('notice').hidden = !message;
  $('notice').textContent = message;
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
  act(() => request(snapshot?.state?.active ? 'stop' : 'start', { tabId: tab?.id })),
);
$('monitor').addEventListener('change', () => {
  const on = $('monitor').checked;
  act(() => request('monitor', { on }));
});
$('silence-stop').addEventListener('change', () => {
  const minutes = Number($('silence-stop').value);
  act(() => request('silence-setting', { minutes }));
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
$('refresh').addEventListener('click', () => {
  actionError = '';
  refresh();
});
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
