import { $, request, size, duration, statusLabel, localDate } from './ui.js';
import { isRoomUrl as isRoom } from './sites.js';
let snapshot = null,
  tab = null,
  busy = false,
  loading = false,
  actionError = '',
  connectionError = '';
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
    ? '无声停录 · ' + duration(state.silenceRemainingMs)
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
  $('room-level').value = state.roomLevelDb ?? -100;
  $('microphone-level').value = state.microphoneLevelDb ?? -100;
  $('room-level').title =
    state.roomLevelDb == null ? '电平未确认' : state.roomLevelDb.toFixed(1) + ' dB';
  $('microphone-level').title =
    state.microphoneLevelDb == null ? '电平未确认' : state.microphoneLevelDb.toFixed(1) + ' dB';
  $('source').textContent = active ? state.title || '房间' : tab?.title || '—';
  $('source').title = active ? state.title || '' : tab?.title || '';
  $('size').textContent = size(active ? state.bytes : latest?.bytes);
  $('committed').textContent = active
    ? state.committedAt
      ? Math.max(0, Math.floor((Date.now() - state.committedAt) / 1000)) + ' 秒前'
      : '等待首片'
    : '—';
  $('db').textContent = active && state.levelDb != null ? state.levelDb.toFixed(1) + ' dB' : '—';
  $('level').value = active && state.levelDb != null ? state.levelDb : -100;
  $('level').title =
    active && state.levelDb != null ? state.levelDb.toFixed(1) + ' dB' : '电平未确认';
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
window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
