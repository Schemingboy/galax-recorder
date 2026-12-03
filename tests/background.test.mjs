import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { isRoomUrl } from '../extension/sites.js';
import { SILENCE_OPTIONS, normalizeSilenceMinutes } from '../extension/silence.js';

const source = (
  await fs.readFile(new URL('../extension/background.js', import.meta.url), 'utf8')
).replace(/^import[\s\S]*?;\r?\n/gm, '');

function harness({ failDownload = false } = {}) {
  const local = {},
    temporary = {},
    sessions = new Map(),
    starts = [],
    downloads = [];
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
        if (message.type === 'export')
          return {
            ok: true,
            data: { size: sessions.get(message.sessionId).bytes, url: 'blob:' + root + 'audio' },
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
        return { url: 'https://galax.lonelyreader.com/room', title: 'room' };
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
                bytesReceived: 10,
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
