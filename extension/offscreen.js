import { RecordingEngine } from './engine.js';
import { recoverAbandoned, getSession } from './store.js';
import {
  exportRecording,
  exportLegacy,
  listLegacy,
  releaseUrl,
  removeExportFile,
} from './exporter.js';
const notify = (message) =>
  chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
const engine = new RecordingEngine({ notify });
const ready = recoverAbandoned();
ready
  .then(() => notify({ type: 'engine-ready' }))
  .catch((error) => notify({ type: 'engine-error', error: error.message }));
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'offscreen') return;
  (async () => {
    try {
      await ready;
      let data;
      switch (message.type) {
        case 'status':
          data = engine.state();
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
          data = await exportRecording(message.sessionId, message.token);
          break;
        case 'legacy-list':
          data = await listLegacy();
          break;
        case 'legacy-export':
          data = await exportLegacy(message.name, message.token);
          break;
        case 'release':
          releaseUrl(message.sessionId, message.token);
          data = true;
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
