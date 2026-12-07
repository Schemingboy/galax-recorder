import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { isRoomUrl, isCapturableUrl, siteLabel, sourceOrigin } from '../extension/sites.js';
import { SILENCE_OPTIONS, normalizeSilenceMinutes } from '../extension/silence.js';
import { abandonedPatch } from '../extension/store.js';

const source = (
  await fs.readFile(new URL('../extension/background.js', import.meta.url), 'utf8')
).replace(/^import[\s\S]*?;\r?\n/gm, '');

function harness({
  failDownload = false,
  exported = null,
  received = 10,
  tabUrl = 'https://galax.lonelyreader.com/room',
  stopResult = true,
  hangExport = false,
  delayedExists = false,
} = {}) {
  const local = {},
    temporary = {},
    sessions = new Map(),
    starts = [],
    downloads = [],
    tabUpdates = [],
    releases = [];
  let state = { active: false },
    listener,
    captures = 0,
    exportsStarted = 0,
    searchCount = 0;
  const root = 'chrome-extension://test/';
  const event = () => ({ addListener() {} });
  const storage = (data) => ({
    async get(defaults) {
      return typeof defaults === 'string'
        ? { [defaults]: data[defaults] }
        : { ...defaults, ...data };
    },
    async set(patch) {
      Object.assign(data, patch);
    },
    async remove(key) {
      delete data[key];
    },
  });
  const store = {
    async getSession(id) {
      return sessions.get(id);
    },
    async listSessions() {
      return [...sessions.values()];
    },
    async updateSession(id, patch) {
      const current = sessions.get(id) || {};
      const value = typeof patch === 'function' ? patch(current) : { ...current, ...patch };
      sessions.set(id, value);
      return value;
    },
    async createSession(value) {
      sessions.set(value.id, value);
    },
    async removeSession(id) {
      sessions.delete(id);
    },
    ACTIVE_STATES: new Set(['recording', 'starting', 'stopping']),
  };
  const chrome = {
    storage: { local: storage(local), session: storage(temporary) },
    runtime: {
      id: 'test',
      getURL: () => root,
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      onInstalled: event(),
      onStartup: event(),
      async getContexts() {
        return [];
      },
      async sendMessage(message) {
        if (message.type === 'status') return { ok: true, data: state };
        if (message.type === 'start') {
          starts.push(message);
          state = message.startAt
            ? { active: true, phase: 'waiting', tabId: 1, startAt: message.startAt }
            : { active: true, id: 'session', tabId: 1 };
          return { ok: true, data: state };
        }
        // hangExport：整理 5 小时录音要几十秒，用永不返回模拟“还在整理”。
        if (message.type === 'export' && hangExport) {
          exportsStarted++;
          return new Promise(() => {});
        }
        if (message.type === 'legacy-list') return { ok: true, data: [] };
        if (message.type === 'stop') {
          state = { active: false };
          return { ok: true, data: stopResult };
        }
        if (message.type === 'export')
          return {
            ok: true,
            data: exported || {
              size: sessions.get(message.sessionId).bytes,
              url: 'blob:' + root + 'audio',
            },
          };
        if (message.type === 'release') {
          releases.push(message);
          return { ok: true, data: true };
        }
        return { ok: true, data: true };
      },
    },
    offscreen: {
      async hasDocument() {
        return true;
      },
    },
    tabs: {
      async get() {
        return { url: tabUrl, title: 'room', mutedInfo: { muted: true } };
      },
      async update(id, change) {
        tabUpdates.push({ id, ...change });
      },
      onRemoved: event(),
    },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    power: { requestKeepAwake() {}, releaseKeepAwake() {} },
    downloads: {
      onChanged: event(),
      async download(value) {
        downloads.push(value);
        if (failDownload) throw new Error('FILE_NO_SPACE');
        return 1;
      },
      async search() {
        searchCount++;
        return downloads.length && !failDownload
          ? [
              {
                id: 1,
                byExtensionId: 'test',
                state: 'complete',
                exists: delayedExists ? searchCount > 1 : true,
                bytesReceived: received,
                filename: 'dukang/test.webm',
                url: downloads[0].url,
              },
            ]
          : [];
      },
    },
    tabCapture: {
      async getMediaStreamId() {
        captures++;
        return 'stream';
      },
      onStatusChanged: event(),
    },
  };
  const reload = () =>
    new vm.Script(source).runInNewContext({
      ...store,
      chrome,
      crypto: webcrypto,
      URL,
      console,
      setTimeout,
      roomUrl: isRoomUrl,
      isCapturableUrl,
      siteLabel,
      sourceOrigin,
      SILENCE_OPTIONS,
      normalizeSilenceMinutes,
      abandonedPatch,
    });
  const request = (type, values = {}, page = 'popup.html') =>
    new Promise((resolve) =>
      listener(
        { target: 'background', type, ...values },
        { id: 'test', url: root + page },
        resolve,
      ),
    );
  reload();
  return {
    local,
    sessions,
    starts,
    downloads,
    tabUpdates,
    releases,
    reload,
    request,
    get captures() {
      return captures;
    },
    get exportsStarted() {
      return exportsStarted;
    },
    temporary,
    setState(value) {
      state = value;
    },
  };
}

test('无效时长被拒绝；有效设置持久化，后台重启后传给引擎', async () => {
  const h = harness();
  for (const minutes of [-1, 1, '20', null]) {
    assert.equal((await h.request('silence-setting', { minutes })).ok, false);
    assert.equal(h.local.silenceStopMinutes, undefined);
  }
  assert.equal((await h.request('silence-setting', { minutes: 20 })).ok, true);
  h.reload();
  assert.equal((await h.request('status')).data.silenceStopMinutes, 20);
  assert.equal((await h.request('start', { tabId: 1 })).ok, true);
  assert.equal(h.starts[0].silenceStopMinutes, 20);
  assert.equal((await h.request('silence-setting', { minutes: 0 })).ok, false);
  assert.equal(h.local.silenceStopMinutes, 20);
});

test('损坏的旧设置按关闭处理，不默默开启自动停录', async () => {
  const h = harness();
  h.local.silenceStopMinutes = '20';
  assert.equal((await h.request('status')).data.silenceStopMinutes, 0);
});

for (const failDownload of [false, true]) {
  test(
    failDownload
      ? '自动停止后下载失败保留音频与重试状态'
      : '自动停止通知触发下载，只有下载终态确认后才标已保存',
    async () => {
      const h = harness({ failDownload });
      h.sessions.set('session', {
        id: 'session',
        state: 'ready',
        stopReason: 'silence-timeout',
        bytes: 10,
        nextSeq: 1,
        exportState: 'none',
        name: 'test.webm',
      });
      await h.request('engine-stopped', { sessionId: 'session' }, 'offscreen.html');
      for (
        let i = 0;
        i < 20 && !['complete', 'interrupted'].includes(h.sessions.get('session').exportState);
        i++
      ) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(h.downloads.length, 1);
      const session = h.sessions.get('session');
      assert.equal(session.exportState, failDownload ? 'interrupted' : 'complete');
      assert.equal(session.bytes, 10);
      assert.equal(session.state, 'ready');
      if (failDownload) assert.equal(session.exportError, 'FILE_NO_SPACE');
    },
  );
}

const m4aSession = () => ({
  id: 'session',
  state: 'ready',
  mime: 'audio/mp4;codecs=mp4a.40.2',
  bytes: 10,
  nextSeq: 3,
  exportState: 'none',
  name: 'test.m4a',
});
async function exportAndSettle(h) {
  await h.request('engine-stopped', { sessionId: 'session' }, 'offscreen.html');
  for (
    let i = 0;
    i < 20 && !['complete', 'interrupted'].includes(h.sessions.get('session').exportState);
    i++
  )
    await new Promise((resolve) => setImmediate(resolve));
  return h.sessions.get('session');
}
const exported = { size: 14, blocks: ['b1', 'b2'], url: 'blob:chrome-extension://test/audio' };

test('M4A 成品按整理后的大小确认下载；只收到分片大小不算保存', async () => {
  const ok = harness({ exported, received: 14 });
  ok.sessions.set('session', m4aSession());
  const saved = await exportAndSettle(ok);
  assert.equal(saved.exportState, 'complete');
  assert.equal(saved.exportBytes, 14);
  assert.deepEqual(saved.exportBlocks, ['b1', 'b2']);

  const short = harness({ exported, received: 10 });
  short.sessions.set('session', m4aSession());
  assert.equal((await exportAndSettle(short)).exportState, 'interrupted');
});

const settled = async (h, id = 'session') => {
  for (
    let i = 0;
    i < 40 && !['complete', 'interrupted'].includes(h.sessions.get(id).exportState);
    i++
  )
    await new Promise((resolve) => setImmediate(resolve));
  return h.sessions.get(id);
};
const recoveredSession = (extra = {}) => ({
  id: 'session',
  state: 'interrupted',
  bytes: 10,
  nextSeq: 1,
  exportState: 'none',
  name: 'test.m4a',
  recoveredAt: Date.now(),
  ...extra,
});

test('浏览器被关闭后重开：中断录音自动导出，两个启动入口并发也只下载一次', async () => {
  const h = harness();
  h.sessions.set('session', recoveredSession());
  // onStartup 与 offscreen 就绪通知各触发一次 library。
  await Promise.all([
    h.request('library'),
    h.request('engine-ready', {}, 'offscreen.html'),
    h.request('library'),
  ]);
  const session = await settled(h);
  assert.equal(h.downloads.length, 1);
  assert.equal(session.exportState, 'complete');
  assert.ok(session.recoveryHandledAt);
  await h.request('library');
  await settled(h);
  assert.equal(h.downloads.length, 1, '已处理的恢复不会重复导出');
});

test('恢复时自动保存失败：备份保留，状态可重试；已保存或无音频的不再保存', async () => {
  const failing = harness({ failDownload: true });
  failing.sessions.set('session', recoveredSession());
  await failing.request('library');
  const session = await settled(failing);
  assert.equal(session.exportState, 'interrupted');
  assert.equal(session.exportError, 'FILE_NO_SPACE');
  assert.equal(session.bytes, 10);

  const skip = harness();
  skip.sessions.set('done', recoveredSession({ id: 'done', exportState: 'complete' }));
  skip.sessions.set('empty', recoveredSession({ id: 'empty', bytes: 0, state: 'failed' }));
  await skip.request('library');
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(skip.downloads.length, 0);
});

test('M4A 清理凭证必须对应成品分块指纹，旧式分片凭证被拒绝', async () => {
  const h = harness({ exported, received: 14 });
  h.sessions.set('session', m4aSession());
  await exportAndSettle(h);
  const old = { id: 'session', bytes: 10, chunks: 3, verifiedAt: Date.now() };
  assert.equal((await h.request('clean', { sessionId: 'session', proof: old })).ok, false);
  assert.ok(h.sessions.has('session'));
  const proof = { id: 'session', bytes: 14, chunks: 2, verifiedAt: Date.now() };
  assert.equal((await h.request('clean', { sessionId: 'session', proof })).ok, true);
  assert.equal(h.sessions.has('session'), false);
});

test('任意普通网页可启动，文件名用站点名，记录来源用于恢复静音', async () => {
  const h = harness({ tabUrl: 'https://www.bilibili.com/video/BV1' });
  const started = await h.request('start', { tabId: 1 });
  assert.equal(started.ok, true, started.error);
  assert.equal(h.starts[0].label, 'bilibili');
  // 来源与原静音状态随启动交给引擎，写进录音（定时开始时录音到点才建立）。
  assert.equal(h.starts[0].sourceOrigin, 'https://www.bilibili.com');
  assert.equal(h.starts[0].restoreMuted, true);
  assert.equal(h.starts[0].startAt, 0);
  // 启动前原本静音：采集成功后解除。
  assert.deepEqual(h.tabUpdates, [{ id: 1, muted: false }]);
});

test('浏览器内部页与应用商店页拒绝启动，不申请采集', async () => {
  for (const tabUrl of [
    'chrome://settings',
    'chrome-extension://abc/popup.html',
    'https://chromewebstore.google.com/detail/x',
    'about:blank',
  ]) {
    const h = harness({ tabUrl });
    const reply = await h.request('start', { tabId: 1 });
    assert.equal(reply.ok, false, tabUrl);
    assert.match(reply.error, /不能录制/);
    assert.equal(h.captures, 0, tabUrl);
  }
});

test('停止后只在标签页仍是同一来源时恢复静音', async () => {
  for (const [tabUrl, expected] of [
    ['https://www.bilibili.com/video/BV2', true],
    ['https://example.com/', false],
  ]) {
    const h = harness({ tabUrl });
    h.sessions.set('session', {
      id: 'session',
      state: 'ready',
      bytes: 10,
      nextSeq: 1,
      exportState: 'complete',
      name: 'x.m4a',
      tabId: 1,
      restoreMuted: true,
      sourceOrigin: 'https://www.bilibili.com',
    });
    await h.request('engine-stopped', { sessionId: 'session' }, 'offscreen.html');
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      h.tabUpdates.some((u) => u.muted === true),
      expected,
      tabUrl,
    );
  }
});

test('定时开始：开始时间随启动交给引擎；超过 12 小时或无效时间被拒绝，不申请采集', async () => {
  const h = harness({ tabUrl: 'https://meet.example.com/abc' });
  const startAt = Date.now() + 30 * 60_000;
  const reply = await h.request('start', { tabId: 1, startAt });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.starts[0].startAt, startAt);
  for (const bad of [Date.now() + 13 * 3600_000, Infinity]) {
    const other = harness();
    const rejected = await other.request('start', { tabId: 1, startAt: bad });
    assert.equal(rejected.ok, false);
    assert.equal(other.captures, 0);
  }
});

test('取消定时开始：只在仍是同一来源时恢复原静音，不触发保存', async () => {
  for (const [tabUrl, muted] of [
    ['https://meet.example.com/abc', true],
    ['https://other.example.org/', false],
  ]) {
    const h = harness({
      tabUrl,
      stopResult: {
        cancelled: true,
        tabId: 1,
        restoreMuted: true,
        sourceOrigin: 'https://meet.example.com',
      },
    });
    const reply = await h.request('stop');
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(h.tabUpdates, muted ? [{ id: 1, muted: true }] : [], tabUrl);
    assert.equal(h.downloads.length, 0);
  }
});

const settle = () => new Promise((r) => setTimeout(r, 20));

test('收尾时状态没写进去（如磁盘满）：不在录的旧「录制中」转为中断并自动保存；正在录的不动', async () => {
  const h = harness();
  const old = Date.now() - 5 * 60_000;
  h.sessions.set('stuck', {
    id: 'stuck',
    state: 'recording',
    bytes: 10,
    nextSeq: 2,
    exportState: 'none',
    startedAt: old,
    updatedAt: old,
    name: 'stuck.m4a',
  });
  h.sessions.set('live', {
    id: 'live',
    state: 'recording',
    bytes: 10,
    nextSeq: 2,
    exportState: 'none',
    startedAt: old,
    updatedAt: old,
    name: 'live.m4a',
  });
  h.sessions.set('fresh', {
    id: 'fresh',
    state: 'recording',
    bytes: 0,
    nextSeq: 0,
    exportState: 'none',
    startedAt: Date.now(),
  });
  h.setState({ active: true, id: 'live', tabId: 1 });
  const reply = await h.request('library');
  assert.equal(reply.ok, true, reply.error);
  await settle();
  assert.equal(h.sessions.get('stuck').state, 'interrupted');
  assert.equal(h.downloads.length, 1, '自动保存');
  assert.equal(h.sessions.get('live').state, 'recording', '当前正在录的不动');
  assert.equal(h.sessions.get('fresh').state, 'recording', '刚开始、还没写入的不动');
});

test('停止后不等保存完成就返回，其他操作不被卡住；重复的停止通知不会再下载一份', async () => {
  const h = harness({
    hangExport: true,
    stopResult: { id: 'session', state: 'ready' },
  });
  h.sessions.set('session', {
    id: 'session',
    state: 'ready',
    bytes: 10,
    nextSeq: 1,
    exportState: 'none',
    name: 'x.m4a',
    tabId: 1,
  });
  const stop = await Promise.race([
    h.request('stop'),
    new Promise((r) => setTimeout(() => r('timeout'), 500)),
  ]);
  assert.notEqual(stop, 'timeout', '停止不能等整理完成');
  const other = await Promise.race([
    h.request('monitor', { on: true }),
    new Promise((r) => setTimeout(() => r('timeout'), 500)),
  ]);
  assert.notEqual(other, 'timeout', '其他操作不被保存卡住');
  // 已经保存过的录音，再来一次停止通知也不重复保存。
  const done = harness({ stopResult: { id: 'session' } });
  done.sessions.set('session', {
    id: 'session',
    state: 'ready',
    bytes: 10,
    nextSeq: 1,
    exportState: 'complete',
    name: 'x.m4a',
  });
  await done.request('engine-stopped', { sessionId: 'session' }, 'offscreen.html');
  await done.request('stop');
  await settle();
  assert.equal(done.downloads.length, 0);
});

test('下载记录被清空后，用户选中的文件核对一致仍可清理备份', async () => {
  const h = harness();
  h.sessions.set('session', {
    id: 'session',
    state: 'ready',
    bytes: 10,
    nextSeq: 2,
    exportState: 'complete',
    exportBytes: 14,
    exportBlocks: ['a', 'b'],
    exportStartedAt: Date.now() - 1000,
    downloadId: 99,
    name: 'x.m4a',
  });
  const proof = { id: 'session', bytes: 14, chunks: 2, verifiedAt: Date.now() };
  const reply = await h.request('clean', { sessionId: 'session', proof });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.sessions.has('session'), false);
});

test('等待定时开始时录音进程重启：恢复原静音，面板说明预约已取消', async () => {
  const h = harness({ tabUrl: 'https://meet.example.com/abc' });
  const reply = await h.request('start', { tabId: 1, startAt: Date.now() + 600_000 });
  assert.equal(reply.ok, true, reply.error);
  assert.ok(h.temporary.schedule, '记下预约');
  h.tabUpdates.length = 0;
  h.setState({ active: false });
  await h.request('library');
  assert.deepEqual(h.tabUpdates, [{ id: 1, muted: true }]);
  const status = await h.request('status');
  assert.match(status.data.scheduleIssue, /定时开始已取消/);
  assert.equal(h.temporary.schedule, undefined);
});

test('未收尾的录音：保留原有说明；一段都没录到的标为失败而不是「待保存」', () => {
  const kept = abandonedPatch(
    { bytes: 10, issue: '麦克风没有打开，本场只录了网页声音', startedAt: 1 },
    5,
  );
  assert.equal(kept.state, 'interrupted');
  assert.match(kept.issue, /^麦克风没有打开.*；浏览器被关闭/);
  const empty = abandonedPatch({ bytes: 0, startedAt: 1 }, 5);
  assert.equal(empty.state, 'failed');
  assert.match(empty.issue, /没有录到音频/);
});

test('本机播放默认打开，录音时网页照常出声；用户关掉后记住', async () => {
  const h = harness();
  assert.equal((await h.request('status')).data.monitor, true);
  await h.request('monitor', { on: false });
  assert.equal((await h.request('status')).data.monitor, false);
  const reply = await h.request('start', { tabId: 1 });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.starts.at(-1).monitor, false);
});

test('下载刚完成时 exists 滞后一次：稍等复查后确认已保存，不误判失败', async () => {
  const h = harness({ delayedExists: true });
  h.sessions.set('session', {
    id: 'session',
    state: 'ready',
    bytes: 10,
    nextSeq: 1,
    exportState: 'none',
    name: 'test.webm',
  });
  const reply = await h.request('export', { sessionId: 'session' });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.sessions.get('session').exportState, 'complete');
  assert.equal(h.releases.length, 1);
});

test('后台重启后录音进程仍在整理：不把 preparing 误判成保存中断', async () => {
  const h = harness();
  h.sessions.set('session', {
    id: 'session',
    state: 'ready',
    bytes: 10,
    nextSeq: 1,
    exportState: 'preparing',
    exportStartedAt: Date.now(),
    name: 'x.m4a',
  });
  h.setState({ active: false, exporting: ['session'] });
  const reply = await h.request('status');
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.sessions.get('session').exportState, 'preparing');
  assert.equal(h.releases.length, 0);
});

test('收尾写状态失败后立刻收到停止通知：就地收敛为中断并自动保存；重导失败不残留旧备注', async () => {
  const h = harness();
  h.sessions.set('stuck', {
    id: 'stuck',
    state: 'recording',
    bytes: 10,
    nextSeq: 2,
    exportState: 'none',
    startedAt: Date.now(),
    name: 'stuck.m4a',
  });
  await h.request('engine-stopped', { sessionId: 'stuck' }, 'offscreen.html');
  await settle();
  assert.equal(h.sessions.get('stuck').state, 'interrupted');
  assert.equal(h.downloads.length, 1);

  const failing = harness({ failDownload: true });
  failing.sessions.set('note', {
    id: 'note',
    state: 'ready',
    bytes: 10,
    nextSeq: 1,
    exportState: 'complete',
    exportNote: '旧降级说明',
    name: 'note.m4a',
  });
  const retry = await failing.request('export', { sessionId: 'note' });
  assert.equal(retry.ok, false);
  assert.equal(failing.sessions.get('note').exportNote, '');
});
