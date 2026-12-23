import { RecordingEngine } from './engine.js';
import { recoverAbandoned, getSession } from './store.js';
import {
  exportRecording,
  exportLegacy,
  listLegacy,
  releaseExport,
  removeExportFile,
  sweepExports,
  exportingIds,
} from './exporter.js';
const notify = (message) =>
  chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
const engine = new RecordingEngine({ notify });
// 启动时找回未收尾的录音，并清掉上一个录音进程留下的临时成品。
// 失败不永久缓存：下一个请求会重试，而不是从此每个请求都报错。
const prepare = () => recoverAbandoned().then(() => sweepExports().catch(() => 0));
let ready = prepare();
ready
  .then(() => notify({ type: 'engine-ready' }))
  .catch((error) => notify({ type: 'engine-error', error: error.message }));
// 后台会被浏览器回收，自己记不住时间；由常驻的录音进程到点叫它。只留最早的一个。
let wakeTimer;
function wakeAt(at) {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => notify({ type: 'wake' }), Math.max(1000, at - Date.now()));
  return true;
}
// 整理 5 小时录音要几十秒；期间每 10 秒给后台发一次消息，避免后台因空闲被浏览器回收。
async function withHeartbeat(work) {
  const timer = setInterval(() => notify({ type: 'export-alive' }), 10_000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'offscreen') return;
  (async () => {
    try {
      ready = ready.catch(prepare);
      await ready;
      let data;
      switch (message.type) {
        case 'status':
          data = { ...engine.state(), exporting: exportingIds() };
          break;
        case 'light':
          data = engine.light(message.from);
          break;
        case 'start':
          data = await engine.start(message);
          break;
        case 'stop':
          data = await engine.stop(message.reason || 'user');
          break;
        case 'monitor':
          data = await engine.setMonitor(message.on);
          break;
        case 'microphone-permission':
          data = (await navigator.permissions.query({ name: 'microphone' })).state;
          break;
        case 'export':
          data = await withHeartbeat(exportRecording(message.sessionId, message.token));
          break;
        case 'wake':
          data = wakeAt(message.at);
          break;
        case 'legacy-list':
          data = await listLegacy();
          break;
        case 'legacy-export':
          data = await exportLegacy(message.name, message.token);
          break;
        case 'release':
          data = await releaseExport(message.sessionId, message.token);
          break;
        case 'remove-export':
          if ((await getSession(message.sessionId))?.state === 'recording')
            throw new Error('不能清理活动录音');
          await removeExportFile(message.sessionId);
          data = true;
          break;
        default:
          throw new Error('不支持的录音操作');
      }
      reply({ ok: true, data });
    } catch (error) {
      reply({ ok: false, error: error.message });
    }
  })();
  return true;
});
