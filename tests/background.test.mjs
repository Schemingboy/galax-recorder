import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { isRoomUrl, isCapturableUrl, siteLabel, sourceOrigin } from '../extension/sites.js';
import { SILENCE_OPTIONS, normalizeSilenceMinutes } from '../extension/silence.js';

const source = (
  await fs.readFile(new URL('../extension/background.js', import.meta.url), 'utf8')
).replace(/^import[\s\S]*?;\r?\n/gm, '');

function harness({
  failDownload = false,
  exported = null,
  received = 10,
  tabUrl = 'https://galax.lonelyreader.com/room',
} = {}) {
  const local = {},
    temporary = {},
    sessions = new Map(),
    starts = [],
    downloads = [],
    tabUpdates = [];
  let state = { active: false },
    listener,
    captures = 0;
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
          state = { active: true, id: 'session', tabId: 1 };
          return { ok: true, data: state };
        }
        if (message.type === 'legacy-list') return { ok: true, data: [] };
        if (message.type === 'export')
          return {
            ok: true,
            data: exported || {
              size: sessions.get(message.sessionId).bytes,
              url: 'blob:' + root + 'audio',
            },
          };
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
        return downloads.length && !failDownload
          ? [
              {
                id: 1,
                byExtensionId: 'test',
                state: 'complete',
                exists: true,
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
      roomUrl: isRoomUrl,
      isCapturableUrl,
      siteLabel,
      sourceOrigin,
      SILENCE_OPTIONS,
      normalizeSilenceMinutes,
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
    reload,
    request,
    get captures() {
      return captures;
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
  assert.equal(h.sessions.get('session').sourceOrigin, 'https://www.bilibili.com');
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
