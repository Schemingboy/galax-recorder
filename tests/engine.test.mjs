import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { SilenceGuard, normalizeSilenceMinutes } from '../extension/silence.js';
import {
  microphoneConstraints,
  microphoneError,
  microphoneInfo,
  acquireWithTimeout,
} from '../extension/microphone.js';

const source =
  (await fs.readFile(new URL('../extension/engine.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export (class|const|function) /gm, '$1 ') + '\nglobalThis.Engine = RecordingEngine;';

function harness({ blockedWrite = null, failWrite = false } = {}) {
  const timers = new Map(),
    records = new Map(),
    events = [];
  let now = 0,
    nextTimer = 0,
    recorderStops = 0,
    meter;
  const track = {
    readyState: 'live',
    muted: false,
    addEventListener() {},
    stop() {
      this.readyState = 'ended';
    },
  };
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  class AudioContext {
    constructor() {
      meter = this;
      this.state = 'running';
      this.db = -90;
      this.destination = {};
    }
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
    }
    createMediaStreamSource() {
      return {
        connect(node) {
          return node;
        },
      };
    }
    createGain() {
      return {
        gain: { value: 0 },
        connect(node) {
          return node;
        },
      };
    }
    createAnalyser() {
      return {
        getFloatTimeDomainData: (values) => {
          if (this.throwRead) throw new Error('meter failed');
          values.fill(10 ** (this.db / 20));
        },
      };
    }
  }
  class MediaRecorder {
    static isTypeSupported() {
      return true;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      recorderStops++;
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['last-audio']), timecode: 0 });
      this.onstop();
    }
  }
  const store = {
    async createSession(value) {
      records.set(value.id, { ...value });
      return { ...value };
    },
    async updateSession(id, patch) {
      const value = { ...records.get(id), ...patch };
      records.set(id, value);
      return { ...value };
    },
    async appendChunk(id, seq, blob) {
      if (blockedWrite) await blockedWrite;
      if (failWrite) throw new Error('disk full');
      const value = records.get(id);
      assert.equal(seq, value.nextSeq);
      return store.updateSession(id, { bytes: value.bytes + blob.size, nextSeq: seq + 1 });
    },
  };
  const context = vm.createContext({
    ...store,
    SilenceGuard,
    normalizeSilenceMinutes,
    microphoneConstraints,
    microphoneError,
    microphoneInfo,
    acquireWithTimeout,
    AudioContext,
    MediaRecorder,
    Blob,
    crypto: webcrypto,
    performance: { now: () => now },
    Date,
    console,
    setInterval(fn, ms) {
      const id = ++nextTimer;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    setTimeout,
  });
  new vm.Script(source).runInContext(context);
  const engine = new context.Engine({
    acquire: async () => stream,
    notify: (value) => events.push(value),
  });
  return {
    engine,
    events,
    records,
    track,
    get meter() {
      return meter;
    },
    get stops() {
      return recorderStops;
    },
    tick(time) {
      now = time;
      for (const timer of [...timers.values()]) if (timer.ms === 250) timer.fn();
    },
    get timerCount() {
      return timers.size;
    },
  };
}

const start = (h, minutes = 20) =>
  h.engine.start({ streamId: 'test', tabId: 1, title: 'test', silenceStopMinutes: minutes });
function quiet(h, end = 1_200_000, begin = 0) {
  for (let t = begin; t <= end; t += 250) h.tick(t);
}

test('检测失败或 AudioContext 暂停时继续录音，不把等待计入无声时间', async () => {
  const h = harness();
  await start(h);
  quiet(h, 1_199_750);
  h.meter.throwRead = true;
  h.tick(1_200_000);
  assert.equal(h.engine.state().silenceMonitoring, false);
  assert.equal(h.engine.state().active, true);
  h.meter.throwRead = false;
  h.tick(1_200_250);
  assert.equal(h.engine.state().silenceRemainingMs, 1_200_000);
  h.meter.state = 'suspended';
  h.tick(1_200_500);
  assert.equal(h.engine.state().silenceMonitoring, false);
  assert.equal(h.stops, 0);
  await h.engine.stop();
});

test('自动停止等待最后分片真正提交后才通知下载，结果是正常完成', async () => {
  let release;
  const blockedWrite = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({ blockedWrite });
  await start(h);
  quiet(h);
  assert.equal(h.stops, 1);
  assert.equal(h.engine.state().phase, 'stopping');
  assert.equal(h.events.filter((e) => e.type === 'engine-stopped').length, 0);
  const stopped = h.engine.stop();
  release();
  const result = await stopped;
  assert.equal(h.stops, 1);
  assert.equal(result.state, 'ready');
  assert.equal(result.stopReason, 'silence-timeout');
  assert.equal(result.issue, '');
  assert.equal(result.bytes, 10);
  assert.equal(result.nextSeq, 1);
  assert.equal(h.events.filter((e) => e.type === 'engine-stopped').length, 1);
  assert.equal(h.track.readyState, 'ended');
  assert.equal(h.timerCount, 0);
});

test('自动收尾遇到写入失败不能报告正常完成', async () => {
  const h = harness({ failWrite: true });
  await start(h);
  quiet(h);
  const result = await h.engine.stop();
  assert.equal(result.state, 'failed');
  assert.match(result.issue, /写入失败/);
  assert.equal(result.bytes, 0);
  assert.equal(h.timerCount, 0);
});

test('默认关闭，静音超过 20 分钟仍录；手动停止仍正常保存', async () => {
  const h = harness();
  await start(h, 0);
  quiet(h, 1_800_000);
  assert.equal(h.stops, 0);
  const result = await h.engine.stop();
  assert.equal(result.stopReason, 'user');
  assert.equal(result.state, 'ready');
});

test('输入被标为 muted 不属于可信电平，恢复后重新计时', async () => {
  const h = harness();
  await start(h);
  quiet(h, 1_199_750);
  h.track.muted = true;
  h.tick(1_200_000);
  assert.equal(h.stops, 0);
  h.track.muted = false;
  h.tick(1_200_250);
  assert.equal(h.engine.state().silenceRemainingMs, 1_200_000);
  await h.engine.stop();
});

test('优先录 AAC 分片 MP4，文件名用本机时间', async () => {
  const { FORMATS, recordingName } = await import('../extension/engine.js');
  assert.equal(FORMATS[0].mime, 'audio/mp4;codecs=mp4a.40.2');
  assert.equal(FORMATS[0].extension, 'm4a');
  assert.ok(
    FORMATS.some((f) => f.extension === 'webm'),
    '旧浏览器可退回 WebM',
  );
  const time = new Date(2026, 11, 2, 14, 6).getTime();
  assert.equal(recordingName(time, 'cd5fc790-0000', 'm4a'), '杜康坊-2026-12-02-1406-cd5f.m4a');
  assert.equal(
    recordingName(time, 'cd5fc790-0000', 'm4a', 'bilibili'),
    'bilibili-2026-12-02-1406-cd5f.m4a',
  );
});
