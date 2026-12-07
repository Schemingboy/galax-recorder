import {
  getSession,
  listSessions,
  updateSession,
  createSession,
  removeSession,
  ACTIVE_STATES,
} from './store.js';
import { isRoomUrl as roomUrl, isCapturableUrl, siteLabel, sourceOrigin } from './sites.js';
import { SILENCE_OPTIONS, normalizeSilenceMinutes } from './silence.js';
const ROOT = chrome.runtime.getURL('');
let creatingOffscreen;
let controls = Promise.resolve();
const exporting = new Map();
const sessionTasks = new Map();
function locked(id, fn) {
  const task = (sessionTasks.get(id) || Promise.resolve()).catch(() => {}).then(fn);
  sessionTasks.set(id, task);
  task
    .finally(() => {
      if (sessionTasks.get(id) === task) sessionTasks.delete(id);
    })
    .catch(() => {});
  return task;
}
const trusted = (sender) => sender.id === chrome.runtime.id && sender.url?.startsWith(ROOT);
const serial = (fn) => {
  const result = controls.then(fn, fn);
  controls = result.catch(() => {});
  return result;
};
async function microphoneSettings() {
  const settings = await chrome.storage.local.get({
    monitor: false,
    microphone: false,
    microphoneDeviceId: '',
    microphoneDeviceLabel: '',
    microphoneConfigured: false,
    microphoneAutoGainControl: true,
    silenceStopMinutes: 0,
  });
  settings.silenceStopMinutes = normalizeSilenceMinutes(settings.silenceStopMinutes);
  // 保留旧版明确选过的设备；旧版隐含默认仍须重新选择。
  if (
    settings.microphoneDeviceId &&
    !['default', 'communications'].includes(settings.microphoneDeviceId)
  )
    settings.microphoneConfigured = true;
  return settings;
}
async function previewLease() {
  const { microphonePreview } = await chrome.storage.session.get('microphonePreview');
  if (!microphonePreview) return null;
  const contexts = await chrome.runtime.getContexts({
    documentIds: [microphonePreview.documentId],
  });
  if (contexts.length) return microphonePreview;
  await chrome.storage.session.remove('microphonePreview');
  return null;
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen)
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['USER_MEDIA', 'BLOBS'],
        justification: '持续录制用户选择的标签页，并安全导出本地录音',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  await creatingOffscreen;
}
async function engine(type, values = {}) {
  await ensureOffscreen();
  const reply = await chrome.runtime.sendMessage({ target: 'offscreen', type, ...values });
  if (!reply?.ok) throw new Error(reply?.error || '录音后台没有响应；备份还在');
  return reply.data;
}
async function badge(state) {
  await chrome.action.setBadgeText({ text: state?.active ? (state.issue ? '!' : 'REC') : '' });
  await chrome.action.setBadgeBackgroundColor({ color: state?.issue ? '#92601d' : '#af352b' });
  if (state?.active) chrome.power.requestKeepAwake('system');
  else chrome.power.releaseKeepAwake();
}
async function restoreTab(session) {
  if (!session?.restoreMuted) return;
  const tab = await chrome.tabs.get(session.tabId).catch(() => null);
  // 仍是同一来源才恢复静音；旧会话没有记录来源，沿用房间域名核对。
  const sameSource = session.sourceOrigin
    ? sourceOrigin(tab?.url) === session.sourceOrigin
    : roomUrl(tab?.url);
  if (tab && sameSource) await chrome.tabs.update(session.tabId, { muted: true }).catch(() => {});
}
async function start(tabId) {
  if (await previewLease()) throw new Error('麦克风正在设置或试录，请结束后再开始录音');
  const state = await engine('status');
  if (state.active || state.starting) throw new Error('已有录音正在进行，请先停止');
  if (!Number.isInteger(tabId)) throw new Error('没有选中标签页');
  const tab = await chrome.tabs.get(tabId);
  if (!isCapturableUrl(tab.url))
    throw new Error('浏览器设置页、扩展页和应用商店页不能录制，请在普通网页上启动');
  const settings = await microphoneSettings();
  if (settings.microphone && !settings.microphoneConfigured)
    throw new Error('请先打开麦克风设置，选择耳机或明确选择系统默认');
  if (settings.microphone && (await engine('microphone-permission')) !== 'granted')
    throw new Error('麦克风未获授权，请打开麦克风设置允许访问');
  // 点击面板获得 activeTab 授权，采集 ID 仍由后台取得。
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const result = await engine('start', {
    streamId,
    tabId,
    title: tab.title,
    label: siteLabel(tab.url),
    ...settings,
  });
  try {
    await updateSession(result.id, {
      restoreMuted: !!tab.mutedInfo?.muted,
      sourceOrigin: sourceOrigin(tab.url),
    });
    // 原生采集会抑制本地播放；采集成功后才解除原标签页静音。
    if (tab.mutedInfo?.muted) await chrome.tabs.update(tabId, { muted: false });
  } catch (error) {
    await engine('stop', { reason: 'startup-error' }).catch(() => {});
    throw error;
  }
  await badge(result);
  return result;
}
function normalizeName(path) {
  return path
    .split(/[\\/]/)
    .pop()
    .replace(/ \(\d+\)(\.[^.]+)$/, '$1');
}
function ownsDownload(session, item) {
  return (
    item.byExtensionId === chrome.runtime.id ||
    (session.exportUrl?.startsWith('blob:' + ROOT) && item.url === session.exportUrl)
  );
}
async function findDownload(session) {
  if (session.downloadId !== undefined) {
    const [item] = await chrome.downloads.search({ id: session.downloadId });
    if (item) return item;
  }
  if (!session.exportStartedAt) return null;
  const items = await chrome.downloads.search({
    startedAfter: new Date(session.exportStartedAt - 1000).toISOString(),
    orderBy: ['-startTime'],
    limit: 100,
  });
  return (
    items.find(
      (item) =>
        ownsDownload(session, item) &&
        (item.url === session.exportUrl || normalizeName(item.filename) === session.name),
    ) || null
  );
}
async function settle(session) {
  const item = await findDownload(session);
  if (!item) return null;
  if (!ownsDownload(session, item)) return null;
  if (
    item.url !== session.exportUrl &&
    item.state !== 'interrupted' &&
    normalizeName(item.filename) !== session.name
  )
    return null;
  const completed =
    item.state === 'complete' &&
    item.exists === true &&
    item.bytesReceived === (session.exportBytes ?? session.bytes);
  const terminal = item.state === 'complete' || item.state === 'interrupted';
  const status = completed ? 'complete' : terminal ? 'interrupted' : 'downloading';
  const updated = await updateSession(session.id, (current) => {
    if (current.exportStartedAt !== session.exportStartedAt) return current;
    return {
      ...current,
      downloadId: item.id,
      exportState: status,
      downloadPath: item.filename,
      exportError: completed ? '' : terminal ? item.error || '下载结果大小不一致或文件已移除' : '',
      ...(completed ? { exportedAt: Date.now() } : {}),
    };
  });
  if (terminal)
    await engine('release', { sessionId: session.id, token: session.exportStartedAt }).catch(
      () => {},
    );
  return updated;
}
async function reconcile() {
  for (const session of await listSessions()) {
    if (!['preparing', 'downloading'].includes(session.exportState) || exporting.has(session.id))
      continue;
    if (!(await settle(session))) {
      await updateSession(session.id, {
        exportState: 'interrupted',
        exportError: '保存被中断，备份还在，可以重新保存',
      });
      await engine('release', { sessionId: session.id, token: session.exportStartedAt }).catch(
        () => {},
      );
    }
  }
}
function beginExport(id) {
  if (exporting.has(id)) return exporting.get(id);
  const operation = locked(id, async () => {
    let session = await getSession(id);
    if (!session || ACTIVE_STATES.has(session.state)) throw new Error('录音尚未结束');
    if (!session.bytes) throw new Error('没有可保存的音频');
    if (session.exportState === 'downloading') {
      const item = await findDownload(session);
      if (item?.state === 'in_progress') return session;
    }
    session = await updateSession(id, {
      exportState: 'preparing',
      exportStartedAt: Date.now(),
      exportError: '',
      downloadId: undefined,
      exportedAt: undefined,
      exportUrl: undefined,
      exportBytes: undefined,
      exportBlocks: undefined,
    });
    try {
      const blob =
        session.state === 'legacy'
          ? await engine('legacy-export', { name: session.name, token: session.exportStartedAt })
          : await engine('export', { sessionId: id, token: session.exportStartedAt });
      // 整理成 M4A 后大小与分片不同，由分块指纹负责核对；原样导出仍须等长。
      if (!blob.blocks && blob.size !== session.bytes) throw new Error('录音文件大小与备份不一致');
      if (blob.blocks && !(blob.size > 0 && blob.blocks.length))
        throw new Error('录音文件生成失败，备份还在');
      session = await updateSession(id, {
        exportUrl: blob.url,
        exportBytes: blob.size,
        exportBlocks: blob.blocks,
      });
      const downloadId = await chrome.downloads.download({
        url: blob.url,
        filename: 'dukang/' + session.name,
        saveAs: false,
        conflictAction: 'uniquify',
      });
      session = await updateSession(id, { downloadId, exportState: 'downloading' });
      await settle(session);
      return await getSession(id);
    } catch (error) {
      await updateSession(id, { exportState: 'interrupted', exportError: error.message });
      await engine('release', { sessionId: id, token: session.exportStartedAt }).catch(() => {});
      throw error;
    }
  }).finally(() => exporting.delete(id));
  exporting.set(id, operation);
  return operation;
}
async function stopped(id) {
  const session = await getSession(id);
  await restoreTab(session);
  await badge(await engine('status'));
  if (session?.bytes && session.exportState === 'none') await beginExport(id).catch(() => {});
}
async function library() {
  await engine('status');
  await reconcile();
  for (const session of await listSessions())
    if (session.recoveredAt && !session.recoveryHandledAt) {
      // 启动通知与 onStartup 可能同时进入；在事务里认领，只处理一次。
      let claimed = false;
      const recovered = await updateSession(session.id, (current) => {
        if (current.recoveryHandledAt) return current;
        claimed = true;
        return { ...current, recoveryHandledAt: Date.now() };
      });
      if (!claimed) continue;
      await restoreTab(recovered);
      // 浏览器被关闭或录音进程丢失后，重开时像正常停止一样自动导出已提交部分。
      if (recovered.bytes && recovered.exportState === 'none')
        beginExport(recovered.id).catch(() => {});
    }
  for (const legacy of await engine('legacy-list'))
    if (!(await getSession(legacy.id))) await createSession(legacy);
  return listSessions();
}
async function clean(id, proof) {
  const session = await getSession(id);
  if (
    !session ||
    session.state === 'legacy' ||
    ACTIVE_STATES.has(session.state) ||
    exporting.has(id)
  )
    throw new Error('这条录音不能清理');
  const expected = session.exportBlocks?.length
    ? { bytes: session.exportBytes, chunks: session.exportBlocks.length }
    : { bytes: session.bytes, chunks: session.nextSeq };
  if (
    proof?.id !== id ||
    proof.bytes !== expected.bytes ||
    proof.chunks !== expected.chunks ||
    !Number.isFinite(proof.verifiedAt) ||
    Date.now() - proof.verifiedAt > 60000 ||
    proof.verifiedAt > Date.now()
  )
    throw new Error('请重新选择录音文件核对，备份还在');
  const verified = await settle(session);
  if (verified?.exportState !== 'complete') throw new Error('录音文件尚未确认存在，备份还在');
  await engine('remove-export', { sessionId: id });
  await removeSession(id);
  return true;
}
async function route(message, sender) {
  switch (message.type) {
    case 'status': {
      const state = await engine('status');
      await reconcile();
      const sessions = await listSessions();
      return { state, recent: sessions.slice(0, 6), ...(await microphoneSettings()) };
    }
    case 'start':
      return serial(() => start(message.tabId));
    case 'silence-setting':
      return serial(async () => {
        if (!SILENCE_OPTIONS.includes(message.minutes)) throw new Error('无声停录时长无效');
        const state = await engine('status');
        if (state.active || state.starting) throw new Error('请先停止录音，再更改自动停录设置');
        await chrome.storage.local.set({ silenceStopMinutes: message.minutes });
        return true;
      });
    case 'stop':
      return serial(async () => {
        const result = await engine('stop');
        if (result) await stopped(result.id);
        return result;
      });
    case 'monitor':
      return serial(async () => {
        const state = await engine('status');
        if (state.active) await engine('monitor', { on: !!message.on });
        await chrome.storage.local.set({ monitor: !!message.on });
        return true;
      });
    case 'microphone':
      return serial(async () => {
        const state = await engine('status');
        if (state.active || state.starting) throw new Error('请先停止录音，再更改麦克风设置');
        const lease = await previewLease();
        if (lease && lease.token !== message.token) throw new Error('请先结束麦克风试录');
        if (message.on && (await engine('microphone-permission')) !== 'granted')
          throw new Error('请先允许麦克风访问');
        const values = { microphone: !!message.on };
        if (typeof message.deviceId === 'string') values.microphoneDeviceId = message.deviceId;
        if (message.configured === true) {
          values.microphoneConfigured = true;
          values.microphoneDeviceLabel = String(message.deviceLabel || '').slice(0, 256);
        }
        if (typeof message.autoGainControl === 'boolean')
          values.microphoneAutoGainControl = message.autoGainControl;
        if (message.on && !message.configured && !(await microphoneSettings()).microphoneConfigured)
          throw new Error('请先打开麦克风设置并选择设备');
        await chrome.storage.local.set(values);
        return true;
      });
    case 'microphone-preview-start':
      return serial(async () => {
        const state = await engine('status');
        if (state.active || state.starting) throw new Error('请先停止录音，再设置或试录麦克风');
        if (await previewLease()) throw new Error('另一个页面正在设置或试录麦克风');
        if (
          !Number.isInteger(sender.tab?.id) ||
          !sender.documentId ||
          sender.url !== ROOT + 'microphone.html'
        )
          throw new Error('请在麦克风设置页试录');
        const token = crypto.randomUUID();
        await chrome.storage.session.set({
          microphonePreview: { token, tabId: sender.tab.id, documentId: sender.documentId },
        });
        return token;
      });
    case 'microphone-preview-end':
      return serial(async () => {
        const lease = await previewLease();
        if (lease?.token === message.token)
          await chrome.storage.session.remove('microphonePreview');
        return true;
      });
    case 'open-microphone':
      return chrome.tabs.create({ url: ROOT + 'microphone.html' });
    case 'library':
      return library();
    case 'export':
      return beginExport(message.sessionId);
    case 'show': {
      const session = await getSession(message.sessionId),
        result = session && (await settle(session));
      if (result?.exportState !== 'complete')
        throw new Error('录音文件未保存完或已被移走，请重新保存');
      await chrome.downloads.show(result.downloadId);
      return true;
    }
    case 'clean':
      return locked(message.sessionId, () => clean(message.sessionId, message.proof));
    case 'open-library':
      return chrome.tabs.create({ url: ROOT + 'recorder.html' });
    default:
      throw new Error('未知操作');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!trusted(sender) || message?.target !== 'background') return;
  if (sender.url === ROOT + 'offscreen.html') {
    if (message.type === 'engine-state') badge(message.state).catch(() => {});
    if (message.type === 'engine-stopped') stopped(message.sessionId).catch(() => {});
    if (message.type === 'engine-ready')
      engine('status')
        .then(badge)
        .then(library)
        .catch(() => {});
    reply({ ok: true });
    return;
  }
  route(message, sender).then(
    (data) => reply({ ok: true, data }),
    (error) => reply({ ok: false, error: error.message }),
  );
  return true;
});
chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state && !delta.error && !delta.exists) return;
  listSessions()
    .then(async (sessions) => {
      const session = sessions.find((s) => s.downloadId === delta.id);
      if (session) await settle(session);
    })
    .catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  serial(async () => {
    const lease = await previewLease();
    if (lease?.tabId === tabId) await chrome.storage.session.remove('microphonePreview');
  }).catch(() => {});
  chrome.offscreen
    .hasDocument()
    .then((exists) => (exists ? engine('status') : null))
    .then((state) => {
      if (state?.active && state.tabId === tabId) return engine('stop', { reason: 'source-ended' });
    })
    .catch(() => {});
});
chrome.tabCapture.onStatusChanged.addListener((info) => {
  if (info.status !== 'stopped' && info.status !== 'error') return;
  // 采集结束也可能来自 offscreen 进程丢失。这里只恢复已提交数据，
  // 开始新录音仍须用户再次点击。
  engine('status')
    .then(badge)
    .then(library)
    .catch(() => {
      chrome.power.releaseKeepAwake();
      chrome.action.setBadgeText({ text: '!' }).catch(() => {});
    });
});
chrome.runtime.onInstalled.addListener(async () => {
  // 移除 v1 遗留的动态注入注册，不再向页面注入钩子。
  await chrome.scripting.unregisterContentScripts({ ids: ['galax-recorder'] }).catch(() => {});
  await library().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  library().catch(() => {});
});
