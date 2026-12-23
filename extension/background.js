import {
  getSession,
  listSessions,
  updateSession,
  createSession,
  removeSession,
  abandonedPatch,
  ACTIVE_STATES,
} from './store.js';
import { isRoomUrl as roomUrl, isCapturableUrl, siteLabel, sourceOrigin } from './sites.js';
import { SILENCE_OPTIONS, normalizeSilenceMinutes } from './silence.js';
import { t, trMsg } from './i18n.js';
const ROOT = chrome.runtime.getURL('');
// 与 engine.js 一致：只选钟点时，最远就是明天的同一时刻。
const MAX_SCHEDULE_MS = 24 * 3600_000;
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
// 新装的存进「拾音」；已经装过的沿用 dukang，免得同一个人的录音分在两处。
async function folder() {
  return (await chrome.storage.local.get({ folder: 'dukang' })).folder;
}
async function microphoneSettings() {
  const settings = await chrome.storage.local.get({
    monitor: true,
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
// 录音自己停了，或一直存不成文件：弹系统通知，图标留红色感叹号，直到用户看过。
const ALERT_ID = 'shiyin-alert';
const ALERT_KEEP_MS = 10 * 60_000;
const STOPPED_BY = {
  'encoder-error': '编码出错',
  'storage-error': '写不进磁盘',
  backpressure: '磁盘长时间写不进去',
  'microphone-ended': '麦克风断开了',
  'mix-interrupted': '混音中断',
  'source-ended': '网页不再提供声音',
};
const hourMinute = (time) =>
  new Date(time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
async function currentAlert() {
  const { alert = null } = await chrome.storage.session.get('alert');
  return alert;
}
async function raiseAlert(alert) {
  const old = await currentAlert();
  // 停止通知和状态对账可能同时走到这里，同一件事只说一次。
  if (old?.sessionId === alert.sessionId && old.kind === alert.kind) return;
  await chrome.storage.session.set({ alert });
  await badge(await engine('status').catch(() => null));
  await chrome.notifications
    .create(ALERT_ID, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title: alert.title,
      message: alert.message,
      priority: 2,
      requireInteraction: true,
    })
    .catch(() => {});
}
async function clearAlert() {
  await chrome.storage.session.remove('alert');
  await chrome.notifications.clear(ALERT_ID).catch(() => {});
}
// 打开面板就算看过：图标恢复；说明再留一会儿，重新打开面板还看得到。
async function seeAlert() {
  const alert = await currentAlert();
  if (!alert) return '';
  if (!alert.seenAt) {
    await chrome.storage.session.set({ alert: { ...alert, seenAt: Date.now() } });
    await chrome.notifications.clear(ALERT_ID).catch(() => {});
    await badge(await engine('status'));
  } else if (Date.now() - alert.seenAt > ALERT_KEEP_MS) {
    await chrome.storage.session.remove('alert');
    return '';
  }
  return alert.text;
}
// 不是用户停的、也不是关网页造成的，才需要叫人。网页已经关掉就没有可接着录的了。
async function alertStopped(session) {
  if (!session || ['user', 'silence-timeout'].includes(session.stopReason)) return;
  if (!['interrupted', 'failed'].includes(session.state)) return;
  // 关网页时，声音先断、标签页后消失；等一下再看网页还在不在。
  if (session.stopReason === 'source-ended') await pause(1000);
  if (!(await sourceTab(session))) return;
  const why = STOPPED_BY[session.stopReason] || '录音进程中断';
  const at = hourMinute(session.endedAt || Date.now());
  const kept = session.bytes ? '之前录的都在' : '没有录到声音';
  await raiseAlert({
    kind: 'stopped',
    sessionId: session.id,
    tabId: session.tabId,
    title: t('录音停了', 'Recording stopped'),
    message: t(
      `${at} ${why}，${kept}。点这里接着录。`,
      `${at} ${trMsg(why)}, ${session.bytes ? 'captured audio is kept' : 'no audio was captured'}. Click to record again.`,
    ),
    text: `${at} 录音停了：${why}，${kept}`,
  });
}
// 点通知：回到那个网页直接接着录。用户上次点图标时给的授权在同一网页里仍有效；
// 失效时（网页换了地址）打开面板，由用户点录制。
async function openAlert() {
  const alert = await currentAlert();
  await chrome.notifications.clear(ALERT_ID).catch(() => {});
  if (alert?.kind === 'save') {
    await seeAlert();
    return chrome.tabs.create({ url: ROOT + 'recorder.html' });
  }
  if (alert?.kind !== 'stopped') return;
  const tab = await chrome.tabs.update(alert.tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  await serial(() => start(alert.tabId)).catch(() => chrome.action.openPopup().catch(() => {}));
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastBadge = '';
async function badge(state) {
  const waiting = state?.phase === 'waiting';
  const alert = state?.active ? null : await currentAlert();
  const unseen = !!alert && !alert.seenAt;
  // 录音中每 5 秒会收到一次状态；徽标没变就不重复设置。
  const key = [state?.active, state?.phase, !!state?.issue, unseen].join('|');
  if (key === lastBadge) return;
  lastBadge = key;
  // 定时开始已经到点开录：不再需要预约记录。进程丢失的情况留给 checkSchedule 处理。
  if (state?.active && !waiting) chrome.storage.session.remove('schedule').catch(() => {});
  await chrome.action.setBadgeText({
    text: state?.active
      ? waiting
        ? t('待', 'WAIT')
        : state.issue
          ? '!'
          : 'REC'
      : unseen
        ? '!'
        : '',
  });
  await chrome.action.setBadgeBackgroundColor({
    color: waiting ? '#5f6b62' : state?.issue ? '#92601d' : '#af352b',
  });
  // 等待定时开始时也保持唤醒，否则电脑睡着会错过开始时间。
  if (state?.active) chrome.power.requestKeepAwake('system');
  else chrome.power.releaseKeepAwake();
}
// 录音的那个标签页还开着、且仍是同一来源才返回；旧会话没有记录来源，沿用房间域名核对。
async function sourceTab(session) {
  const tab = await chrome.tabs.get(session.tabId).catch(() => null);
  const sameSource = session.sourceOrigin
    ? sourceOrigin(tab?.url) === session.sourceOrigin
    : roomUrl(tab?.url);
  return tab && sameSource ? tab : null;
}
async function restoreTab(session) {
  if (!session?.restoreMuted) return;
  if (await sourceTab(session))
    await chrome.tabs.update(session.tabId, { muted: true }).catch(() => {});
}
async function start(tabId, startAt = 0) {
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
  if (startAt && (!Number.isFinite(startAt) || startAt > Date.now() + MAX_SCHEDULE_MS))
    throw new Error('定时开始时间无效');
  // 点击面板获得 activeTab 授权，采集 ID 仍由后台取得。定时开始也在此刻接上网页。
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const result = await engine('start', {
    streamId,
    tabId,
    title: tab.title,
    label: siteLabel(tab.url),
    restoreMuted: !!tab.mutedInfo?.muted,
    sourceOrigin: sourceOrigin(tab.url),
    startAt: startAt || 0,
    ...settings,
  });
  try {
    // 原生采集会抑制本地播放；采集成功后才解除原标签页静音。
    if (tab.mutedInfo?.muted) await chrome.tabs.update(tabId, { muted: false });
  } catch (error) {
    await engine('stop', { reason: 'startup-error' }).catch(() => {});
    throw error;
  }
  // 记下预约，录音进程意外重启时用来恢复静音并告诉用户预约已取消。
  if (result.phase === 'waiting')
    await chrome.storage.session.set({
      schedule: {
        tabId,
        restoreMuted: !!tab.mutedInfo?.muted,
        sourceOrigin: sourceOrigin(tab.url),
        startAt,
      },
    });
  await chrome.storage.session.remove('scheduleIssue');
  await clearAlert();
  await badge(result);
  return result;
}
// 预约在录音进程里；进程重启后预约已不在，恢复标签页并留下说明。
async function checkSchedule(state) {
  const { schedule } = await chrome.storage.session.get('schedule');
  if (!schedule || state?.active || state?.starting) return;
  await chrome.storage.session.remove('schedule');
  await restoreTab(schedule);
  await chrome.storage.session.set({ scheduleIssue: '录音进程中断，定时开始已取消' });
}
function normalizeName(path) {
  return String(path || '')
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
// 下载刚完成时，Chrome 的 exists 可能滞后于 state=complete（大文件重命名或杀软扫描）；
// 字节已齐全但 exists 暂为 false 时稍等一次再判终态，免得误删刚整理好的临时成品。
const EXISTS_RETRY_MS = 800;
async function settle(session) {
  let item = await findDownload(session);
  if (!item) return null;
  if (!ownsDownload(session, item)) return null;
  if (
    item.url !== session.exportUrl &&
    item.state !== 'interrupted' &&
    normalizeName(item.filename) !== session.name
  )
    return null;
  const expectedBytes = session.exportBytes ?? session.bytes;
  if (
    session.exportState !== 'complete' &&
    item.state === 'complete' &&
    item.bytesReceived === expectedBytes &&
    item.exists !== true
  ) {
    await new Promise((resolve) => setTimeout(resolve, EXISTS_RETRY_MS));
    item = (await findDownload(session)) || item;
  }
  const completed =
    item.state === 'complete' && item.exists === true && item.bytesReceived === expectedBytes;
  const terminal = item.state === 'complete' || item.state === 'interrupted';
  const status = completed ? 'complete' : terminal ? 'interrupted' : 'downloading';
  const updated = await updateSession(session.id, (current) => {
    if (current.exportStartedAt !== session.exportStartedAt) return current;
    const known = { ...current, downloadId: item.id, downloadPath: item.filename };
    // 备份从第一次确认存好那天起留 7 天，之后再核对不能把日子往后推。
    if (completed)
      return {
        ...known,
        exportState: status,
        exportError: '',
        exportedAt: current.exportedAt || Date.now(),
        saveAttempts: 0,
        retryAt: undefined,
      };
    if (!terminal) return { ...known, exportState: status, exportError: '' };
    if (current.exportState === 'interrupted') return known;
    if (current.exportedAt && item.state === 'complete')
      return { ...known, exportState: status, exportError: '录音文件已移走或改名，备份还在' };
    return { ...known, ...saveFailed(current, item.error || '录音文件大小不一致') };
  });
  if (terminal)
    await engine('release', { sessionId: session.id, token: session.exportStartedAt }).catch(
      () => {},
    );
  if (updated.exportState === 'interrupted') await afterFailure(updated);
  return updated;
}
// 没存成就自动再试，间隔越来越长；都不成才叫人。用户自己取消的、存好后又移走文件的不再试。
const RETRY_DELAYS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000];
function saveFailed(current, message) {
  const attempts = (current.saveAttempts || 0) + 1;
  const retry = current.state !== 'legacy' && !/USER_CANCELED/.test(message);
  const delay = retry && RETRY_DELAYS[attempts - 1];
  return {
    exportState: 'interrupted',
    exportError: message,
    saveAttempts: retry ? attempts : 0,
    retryAt: delay ? Date.now() + delay : undefined,
  };
}
async function afterFailure(session) {
  if (session.retryAt) return planRetry();
  if ((session.saveAttempts || 0) <= RETRY_DELAYS.length) return;
  await raiseAlert({
    kind: 'save',
    sessionId: session.id,
    title: t('录音还没存成文件', 'Recording not saved yet'),
    message: t(
      `${session.name} 试了几次都没存进下载文件夹，备份还在。点这里打开录音库。`,
      `${session.name} could not be saved to Downloads after several tries. Backup is safe in the Library.`,
    ),
    text: '录音还没存成文件，备份还在，可到录音库重新保存',
  });
}
// 后台随时会被浏览器回收，到点由录音进程叫醒。
async function planRetry() {
  const times = (await listSessions()).map((s) => s.retryAt).filter(Boolean);
  if (times.length) await engine('wake', { at: Math.min(...times) }).catch(() => {});
}
async function retrySaves() {
  for (const s of await listSessions())
    if (s.retryAt && s.retryAt <= Date.now()) beginExport(s.id, { auto: true }).catch(() => {});
  await planRetry();
}
// 存好满 7 天、录音文件还在原处，备份就自动清理；拿不准的一律留着。
const KEEP_MS = 7 * 24 * 3600_000;
const SWEEP_EVERY_MS = 3600_000;
// 查询下载记录会让浏览器去看一眼文件还在不在，但它约 10 秒才真看一次，之前给的都是旧答案；
// 所以连问 45 秒，中间只要有一次说不在，就留着备份。机械硬盘要先转起来，也等得到。
const FILE_CHECK_MS = 3_000;
const FILE_CHECKS = 16;
let lastSweep = 0;
const expired = (s) =>
  s?.exportState === 'complete' &&
  s.state !== 'legacy' &&
  !ACTIVE_STATES.has(s.state) &&
  !!s.exportedAt &&
  Date.now() - s.exportedAt >= KEEP_MS;
async function inPlace(session) {
  const item = await findDownload(session);
  return (
    !!item &&
    ownsDownload(session, item) &&
    item.state === 'complete' &&
    item.exists === true &&
    item.filename === session.downloadPath &&
    item.bytesReceived === (session.exportBytes ?? session.bytes)
  );
}
async function sweepBackups() {
  if (Date.now() - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = Date.now();
  const due = (await listSessions()).filter(expired);
  const missing = new Set();
  for (let round = 0; due.length > missing.size && round < FILE_CHECKS; round++) {
    if (round) await pause(FILE_CHECK_MS);
    for (const s of due) if (!missing.has(s.id) && !(await inPlace(s))) missing.add(s.id);
  }
  for (const { id } of due) {
    // 大场次的清理会占住录音库一两秒；正在录就留到下次。
    const state = await engine('status');
    if (state.active || state.starting) {
      lastSweep = 0;
      return;
    }
    await locked(id, () => expire(id, missing.has(id))).catch(() => {});
  }
}
async function expire(id, missing) {
  const session = await getSession(id);
  // 等待期间用户可能重新保存过或手动清理过，按此刻的样子再核一遍。
  if (!expired(session) || exporting.has(id)) return;
  if (missing || !(await inPlace(session))) {
    await updateSession(id, { keepNote: '没找到当初保存的文件，备份继续留着' });
    return;
  }
  await engine('remove-export', { sessionId: id });
  await removeSession(id);
}
async function reconcile() {
  const candidates = (await listSessions()).filter(
    (s) => ['preparing', 'downloading'].includes(s.exportState) && !exporting.has(s.id),
  );
  if (!candidates.length) return;
  // 后台刚被重启时内存里的 exporting 为空，但录音进程可能仍在整理；先问一次再判中断。
  const state = await engine('status').catch(() => null);
  const runningInOffscreen = new Set(state?.exporting || []);
  for (const session of candidates) {
    if (runningInOffscreen.has(session.id)) continue;
    await locked(session.id, async () => {
      const current = await getSession(session.id);
      if (
        !current ||
        !['preparing', 'downloading'].includes(current.exportState) ||
        exporting.has(session.id)
      )
        return;
      if (!(await settle(current))) {
        const failed = await updateSession(session.id, (value) => ({
          ...value,
          ...saveFailed(value, '保存被中断，备份还在，可以重新保存'),
        }));
        await afterFailure(failed);
        await engine('release', { sessionId: session.id, token: current.exportStartedAt }).catch(
          () => {},
        );
      }
    });
  }
}
// auto：停止或找回后自动保存。入口可能同时来两次，只在还没保存过时才保存。
function beginExport(id, { auto = false } = {}) {
  if (exporting.has(id)) return exporting.get(id);
  const operation = locked(id, async () => {
    let session = await getSession(id);
    if (!session || ACTIVE_STATES.has(session.state)) throw new Error('录音尚未结束');
    if (!session.bytes) throw new Error('没有可保存的音频');
    const due = session.exportState === 'interrupted' && session.retryAt <= Date.now();
    if (auto && session.exportState !== 'none' && !due) return session;
    if (session.exportState === 'downloading') {
      const item = await findDownload(session);
      if (item?.state === 'in_progress') return session;
    }
    session = await updateSession(id, {
      exportState: 'preparing',
      exportStartedAt: Date.now(),
      exportError: '',
      exportNote: '',
      keepNote: '',
      retryAt: undefined,
      // 用户亲手点的重新计次；自动再试的接着数。
      ...(auto ? {} : { saveAttempts: 0 }),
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
        exportNote: blob.note || '',
      });
      const downloadId = await chrome.downloads.download({
        url: blob.url,
        filename: (await folder()) + '/' + session.name,
        saveAs: false,
        conflictAction: 'uniquify',
      });
      session = await updateSession(id, { downloadId, exportState: 'downloading' });
      await settle(session);
      return await getSession(id);
    } catch (error) {
      const failed = await updateSession(id, (current) =>
        current.exportState === 'interrupted'
          ? current
          : { ...current, ...saveFailed(current, error.message) },
      );
      await afterFailure(failed).catch(() => {});
      await engine('release', { sessionId: id, token: session.exportStartedAt }).catch(() => {});
      throw error;
    }
  }).finally(() => exporting.delete(id));
  exporting.set(id, operation);
  return operation;
}
// 取消定时开始：没有录音，只恢复标签页原来的静音。
async function cancelled(info) {
  await chrome.storage.session.remove('schedule');
  await restoreTab(info);
  await badge(await engine('status'));
}
// 停止后恢复标签页、更新徽标，并开始自动保存。保存要几十秒，不等它，
// 否则停止按钮和其他操作要一直等到文件下载完。
async function stopped(id) {
  let session = await getSession(id);
  await restoreTab(session);
  const state = await engine('status');
  await badge(state);
  // 收尾写状态失败（如磁盘满）会残留「录制中」；若此刻已可写且不再录它，就地收尾。
  if (session && ACTIVE_STATES.has(session.state) && !(state.active && state.id === id)) {
    session = await updateSession(id, (current) =>
      ACTIVE_STATES.has(current.state) ? { ...current, ...abandonedPatch(current) } : current,
    ).catch(() => session);
  }
  if (session?.bytes && !ACTIVE_STATES.has(session.state))
    beginExport(id, { auto: true }).catch(() => {});
  await alertStopped(session);
}
// 收尾时写不进状态（如磁盘满）的录音会一直停在「录制中」。
// 不是当前正在录、且 10 秒以上没有新写入的，按中断处理并自动保存。
const STALE_MS = 10_000;
async function settleStale() {
  const sessions = await listSessions();
  const now = Date.now();
  const suspects = sessions.filter(
    (s) => ACTIVE_STATES.has(s.state) && now - (s.updatedAt || s.startedAt) > STALE_MS,
  );
  if (!suspects.length) return;
  // 列出之后再问一次录音进程，避免把刚开始的录音误判。
  const state = await engine('status');
  if (state.starting) return;
  for (const s of suspects)
    if (!(state.active && state.id === s.id))
      await updateSession(s.id, (current) =>
        ACTIVE_STATES.has(current.state) ? { ...current, ...abandonedPatch(current) } : current,
      );
}
async function library() {
  await checkSchedule(await engine('status'));
  await settleStale();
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
      await alertStopped(recovered);
      // 浏览器被关闭或录音进程丢失后，重开时像正常停止一样自动导出已提交部分。
      if (recovered.bytes) beginExport(recovered.id, { auto: true }).catch(() => {});
    }
  for (const legacy of await engine('legacy-list'))
    if (!(await getSession(legacy.id))) await createSession(legacy);
  await retrySaves();
  sweepBackups().catch(() => {});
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
  // 用户刚选中的文件已逐块核对一致。下载记录被清空时查不到记录，以核对为准；
  // 查得到记录却显示文件已移除或未完成，仍然拦下。
  const verified = await settle(session);
  if (verified ? verified.exportState !== 'complete' : session.exportState !== 'complete')
    throw new Error('录音文件尚未确认存在，备份还在');
  await engine('remove-export', { sessionId: id });
  await removeSession(id);
  return true;
}
// 用户在录音库里确认删除的。存好且文件还在的不走这里，走「清理备份」先核对文件。
async function discard(id) {
  const session = await getSession(id);
  if (!session) return;
  if (
    session.state === 'legacy' ||
    ACTIVE_STATES.has(session.state) ||
    exporting.has(id) ||
    (session.exportState === 'complete' && !session.keepNote)
  )
    throw new Error('这条录音不能删除');
  await engine('remove-export', { sessionId: id });
  await removeSession(id, { discard: true });
}
async function route(message, sender) {
  switch (message.type) {
    case 'status': {
      const state = await engine('status');
      await reconcile();
      const sessions = await listSessions();
      const { scheduleIssue = '' } = await chrome.storage.session.get('scheduleIssue');
      const alert = sender.url === ROOT + 'popup.html' ? await seeAlert() : '';
      return {
        state,
        recent: sessions.slice(0, 6),
        scheduleIssue,
        alert,
        ...(await microphoneSettings()),
      };
    }
    case 'start':
      return serial(() => start(message.tabId, Number(message.startAt) || 0));
    case 'silence-setting':
      return serial(async () => {
        if (!SILENCE_OPTIONS.includes(message.minutes)) throw new Error('无声停止时长无效');
        const state = await engine('status');
        if (state.active || state.starting) throw new Error('录制或预约中不能更改无声停止');
        await chrome.storage.local.set({ silenceStopMinutes: message.minutes });
        return true;
      });
    case 'stop':
      return serial(async () => {
        const result = await engine('stop');
        if (result?.cancelled) await cancelled(result);
        else if (result?.id && !result.pending) await stopped(result.id);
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
    case 'show':
      return locked(message.sessionId, async () => {
        const session = await getSession(message.sessionId),
          result = session && (await settle(session));
        if (result?.exportState !== 'complete')
          throw new Error('录音文件未保存完或已被移走，请重新保存');
        await chrome.downloads.show(result.downloadId);
        return true;
      });
    case 'clean':
      return locked(message.sessionId, () => clean(message.sessionId, message.proof));
    case 'discard': {
      // 一条删不掉不耽误别的，最后再说。
      let failure;
      for (const id of message.sessionIds || [message.sessionId])
        await locked(id, () => discard(id)).catch((error) => (failure ||= error));
      if (failure) throw failure;
      return true;
    }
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
    if (message.type === 'engine-cancelled') cancelled(message).catch(() => {});
    if (message.type === 'wake') retrySaves().catch(() => {});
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
      if (session)
        await locked(session.id, async () => {
          const current = await getSession(session.id);
          if (current?.downloadId === delta.id) await settle(current);
        });
    })
    .catch(() => {});
});
chrome.notifications.onClicked.addListener((id) => {
  if (id === ALERT_ID) openAlert().catch(() => {});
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
chrome.runtime.onInstalled.addListener(async ({ reason } = {}) => {
  if (reason === 'install') await chrome.storage.local.set({ folder: '拾音' });
  // 移除 v1 遗留的动态注入注册，不再向页面注入钩子。
  await chrome.scripting.unregisterContentScripts({ ids: ['galax-recorder'] }).catch(() => {});
  await library().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  library().catch(() => {});
});
