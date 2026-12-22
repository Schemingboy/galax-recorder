import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { SilenceGuard, normalizeSilenceMinutes } from '../extension/silence.js';
import { LightTrace } from '../extension/light.js';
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

function harness({
  blockedWrite = null,
  // 数字：先失败这么多次再恢复；true：一直写不进去。
  failWrite = false,
  // 写入报错但其实已经落盘（提交成功、回执丢失）。
  lostReceipt = false,
  acquireMicrophone,
  hangStop = false,
  suspendAudio = false,
} = {}) {
  const timers = new Map(),
    records = new Map(),
    events = [],
    order = [];
  let now = 0,
    nextTimer = 0,
    recorderStops = 0,
    sources = 0,
    failures = 0,
    recorder,
    meter;
  const recorders = [],
    chunks = [],
    brokenEncoders = { left: 0 };
  const disk = { failWrite };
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
      // suspendAudio：模拟浏览器不让 AudioContext 运行（如自动播放限制）。
      this.state = suspendAudio ? 'suspended' : 'running';
      this.db = -90;
      this.destination = {};
    }
    async resume() {
      if (!suspendAudio) this.state = 'running';
    }
    addEventListener() {}
    createMediaStreamDestination() {
      const mixed = { readyState: 'live', muted: false, stop() {} };
      return { stream: { getAudioTracks: () => [mixed], getTracks: () => [mixed] } };
    }
    async close() {
      this.state = 'closed';
    }
    createMediaStreamSource() {
      sources++;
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
      if (brokenEncoders.left > 0) {
        brokenEncoders.left--;
        throw new Error('Internal Error.');
      }
      this.state = 'recording';
      recorder = this;
      recorders.push(this);
    }
    // 与真实浏览器同一顺序（2026-12-11 实测）：报错 → 交出最后一片 → 停止。
    crash(last = new Blob(['tail'])) {
      this.onerror({ error: new Error('Internal Error.') });
      this.state = 'inactive';
      this.ondataavailable({ data: last, timecode: 0 });
      this.onstop();
    }
    stop() {
      recorderStops++;
      // hangStop：编码器卡死，stop() 之后永远不触发 onstop。
      if (hangStop) return;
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
    async getSession(id) {
      return records.get(id);
    },
    async appendChunk(id, seq, blob, capturedAt, timecode, restarted, light) {
      if (blockedWrite) await blockedWrite;
      if (disk.failWrite === true || failures < disk.failWrite) {
        failures++;
        throw new Error('disk full');
      }
      const value = records.get(id);
      assert.equal(seq, value.nextSeq);
      chunks.push({ seq, text: await blob.text(), restarted, light });
      const saved = await store.updateSession(id, {
        bytes: value.bytes + blob.size,
        nextSeq: seq + 1,
      });
      if (lostReceipt && seq === 0) throw new Error('connection lost');
      return saved;
    },
  };
  const context = vm.createContext({
    ...store,
    SilenceGuard,
    LightTrace,
    normalizeSilenceMinutes,
    microphoneConstraints,
    microphoneError,
    microphoneInfo,
    acquireWithTimeout,
    AudioContext,
    MediaRecorder,
    Blob,
    AbortController,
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
    clearTimeout,
  });
  new vm.Script(source).runInContext(context);
  const engine = new context.Engine({
    acquire: async () => {
      order.push('tab');
      return stream;
    },
    ...(acquireMicrophone
      ? {
          acquireMicrophone: (...args) => {
            order.push('mic');
            return acquireMicrophone(...args);
          },
        }
      : {}),
    stopTimeoutMs: 50,
    flushTimeoutMs: 120,
    retryMs: 1,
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
    order,
    disk,
    chunks,
    recorders,
    brokenEncoders,
    get failures() {
      return failures;
    },
    get sources() {
      return sources;
    },
    get recorder() {
      return recorder;
    },
    // 等待开始时间的检查每 500 ms 一次；把预约时间拨到现在，模拟到点。
    async reachStartTime() {
      engine.waiting.startAt = Date.now() - 1;
      for (const timer of [...timers.values()]) if (timer.ms === 500) timer.fn();
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

// 开始后先出一次声音：无声计时从本场第一次听到声音后才算。
async function start(h, minutes = 20) {
  const state = await h.engine.start({
    streamId: 'test',
    tabId: 1,
    title: 'test',
    silenceStopMinutes: minutes,
  });
  h.meter.db = -20;
  h.tick(0);
  h.meter.db = -90;
  return state;
}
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

// 等到结果出现再往下走，最多 5 秒：死等固定毫秒数，电脑忙时会误报失败。
const until = async (done) => {
  const limit = Date.now() + 5000;
  while (!done() && Date.now() < limit) await new Promise((r) => setTimeout(r, 5));
};
const say = (h, text) => h.recorder.ondataavailable({ data: new Blob([text]), timecode: 0 });

test('磁盘一时写不进去：录音不停，恢复后按原顺序补写，一片不丢', async () => {
  const h = harness({ failWrite: true });
  await start(h, 0);
  for (const text of ['one', 'two', 'three']) say(h, text);
  await until(() => h.engine.state().issue);
  assert.equal(h.engine.state().phase, 'recording');
  assert.match(h.engine.state().issue, /录音没有停/);
  assert.equal(h.chunks.length, 0);
  h.disk.failWrite = false;
  await until(() => !h.engine.state().issue);
  assert.equal(h.engine.state().issue, '');
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
  assert.equal(result.issue, '');
  assert.deepEqual(
    h.chunks.map((c) => c.text),
    ['one', 'two', 'three', 'last-audio'],
  );
});

test('月光随每一片存下；算不出来时照样录、照样写', async () => {
  const h = harness();
  await start(h, 0);
  say(h, 'one');
  await until(() => h.chunks.length === 1);
  assert.equal(h.chunks[0].light.length, 480);
  h.engine.current.light = null;
  say(h, 'two');
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
  assert.deepEqual(
    h.chunks.map((c) => c.text),
    ['one', 'two', 'last-audio'],
  );
});

test('停止时磁盘仍写不进去：不冒充已完成，不卡住停止；恢复后补写并通知保存', async () => {
  const h = harness({ failWrite: true });
  await start(h);
  quiet(h);
  const result = await h.engine.stop();
  assert.equal(result.pending, true);
  assert.equal(h.engine.state().phase, 'stopping');
  assert.equal(h.track.readyState, 'ended', '网页和麦克风先放开，不跟着等磁盘');
  assert.equal(
    h.events.some((e) => e.type === 'engine-stopped'),
    false,
  );
  h.disk.failWrite = false;
  await until(() => h.events.some((e) => e.type === 'engine-stopped'));
  const [session] = [...h.records.values()];
  assert.equal(session.state, 'ready');
  assert.equal(session.bytes, 10);
  assert.equal(h.events.filter((e) => e.type === 'engine-stopped').length, 1);
  assert.equal(h.engine.state().active, false);
  assert.equal(h.timerCount, 0);
});

test('写入报错但其实已经写成：以账本为准，不重复写同一片', async () => {
  const h = harness({ lostReceipt: true });
  await start(h, 0);
  say(h, 'one');
  say(h, 'two');
  await until(() => h.chunks.length === 2);
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
  assert.deepEqual(
    h.chunks.map((c) => c.seq),
    [0, 1, 2],
  );
});

test('账本对不上是重试也不会好的错误：停止并说明，不无限重试', async () => {
  const h = harness();
  await start(h, 0);
  h.engine.write = async () => {
    throw Object.assign(new Error('分片顺序错误'), { permanent: true });
  };
  say(h, 'one');
  await until(() => [...h.records.values()][0].state === 'failed');
  const [session] = [...h.records.values()];
  assert.equal(session.state, 'failed');
  assert.match(session.issue, /写入失败：分片顺序错误/);
});

test('编码器报错：网页声音还在就换一个接着录，写进同一场并标出接点', async () => {
  const h = harness();
  await start(h, 0);
  say(h, 'one');
  h.recorder.crash();
  await until(() => h.recorders.length === 2 && !h.engine.state().issue);
  assert.equal(h.recorders.length, 2);
  assert.equal(h.engine.state().phase, 'recording');
  assert.equal(h.engine.state().issue, '');
  assert.equal(h.track.readyState, 'live');
  say(h, 'two');
  const result = await h.engine.stop();
  assert.equal(h.records.size, 1);
  assert.equal(result.state, 'ready');
  assert.match(result.issue, /编码器中断过 1 次，已自动接上/);
  assert.deepEqual(
    h.chunks.map((c) => [c.text, !!c.restarted]),
    [
      ['one', false],
      ['tail', false],
      ['two', true],
      ['last-audio', false],
    ],
  );
});

test('新编码器一时起不来：隔一会儿再换；一直不行才停，并写明原因', async () => {
  const h = harness();
  await start(h, 0);
  h.brokenEncoders.left = 3;
  h.recorder.crash();
  await until(() => h.recorders.length === 2);
  assert.equal(h.engine.state().phase, 'recording');
  assert.equal(h.recorders.length, 2);
  say(h, 'two');
  h.brokenEncoders.left = 99;
  h.recorder.crash();
  await until(() => !h.engine.state().active);
  const [session] = [...h.records.values()];
  assert.equal(session.state, 'interrupted');
  assert.equal(session.stopReason, 'encoder-error');
  assert.match(session.issue, /编码失败：Internal Error/);
  assert.equal(h.engine.state().active, false);
});

test('编码器停下时网页已经没有声音来源：照常收尾，不再重启', async () => {
  const h = harness();
  await start(h, 0);
  say(h, 'one');
  h.track.readyState = 'ended';
  h.recorder.crash();
  await until(() => !h.engine.state().active);
  assert.equal(h.recorders.length, 1);
  assert.equal([...h.records.values()][0].stopReason, 'source-ended');
});

test('编码器长时间不出数据：先让它交出手里的数据，再换一个接着录', async () => {
  const h = harness();
  await start(h, 0);
  const session = h.engine.current;
  session.lastDataAt = Date.now() - 41_000;
  h.engine.watch(session);
  await until(() => h.recorders.length === 2);
  assert.equal(h.recorders.length, 2);
  assert.equal(h.engine.state().phase, 'recording');
  say(h, 'two');
  assert.equal(h.engine.state().issue, '');
  await h.engine.stop();
  assert.deepEqual(
    h.chunks.map((c) => c.text),
    ['last-audio', 'two', 'last-audio'],
  );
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

const schedule = (h, extra = {}) =>
  h.engine.start({
    streamId: 'test',
    tabId: 7,
    title: 'meeting',
    startAt: Date.now() + 60_000,
    restoreMuted: true,
    sourceOrigin: 'https://meet.example.com',
    ...extra,
  });
function fakeMicrophone() {
  const micTrack = {
    readyState: 'live',
    muted: false,
    label: 'Headset',
    addEventListener() {},
    getSettings: () => ({}),
    stop() {
      this.readyState = 'ended';
    },
  };
  return { getAudioTracks: () => [micTrack], getTracks: () => [micTrack] };
}

test('定时开始：等待期间只接上网页、不建录音；到点才开始写入并记下预约时间', async () => {
  const h = harness();
  const waiting = await schedule(h);
  assert.equal(waiting.phase, 'waiting');
  assert.equal(waiting.active, true);
  assert.equal(h.records.size, 0, '等待期间不产生录音');
  await assert.rejects(schedule(h), /已有录音/);
  await h.reachStartTime();
  const state = h.engine.state();
  assert.equal(state.phase, 'recording');
  assert.equal(h.records.size, 1);
  const record = [...h.records.values()][0];
  assert.ok(record.scheduledAt > 0);
  assert.equal(record.restoreMuted, true);
  assert.equal(record.sourceOrigin, 'https://meet.example.com');
  assert.equal(h.track.readyState, 'live', '沿用预约时接上的网页声音');
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
});

test('取消预约：释放采集、不留录音，返回恢复静音所需信息', async () => {
  const h = harness();
  await schedule(h);
  const result = await h.engine.stop();
  assert.equal(result.cancelled, true);
  assert.equal(result.tabId, 7);
  assert.equal(result.restoreMuted, true);
  assert.equal(result.issue, '');
  assert.equal(h.track.readyState, 'ended');
  assert.equal(h.records.size, 0);
  assert.equal(h.timerCount, 0);
  assert.equal(h.engine.state().active, false);
  assert.ok(h.events.some((e) => e.type === 'engine-cancelled'));
});

test('等待中网页被关：预约取消并留下说明；下次开始时说明清除', async () => {
  const h = harness();
  await schedule(h);
  await h.engine.stop('source-ended');
  assert.match(h.engine.state().issue, /网页已关闭/);
  assert.equal(h.records.size, 0);
  const h2 = harness();
  await schedule(h2);
  await h2.engine.stop('source-ended');
  await assert.rejects(h2.engine.start({ startAt: Date.now() + 25 * 3600_000 }), /24 小时/);
});

test('定时开始到点麦克风打不开：只录网页声音并标明；手动开始时同样失败则不开始', async () => {
  let calls = 0;
  const h = harness({
    acquireMicrophone: async () => {
      calls++;
      if (calls > 1) throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
      return fakeMicrophone();
    },
  });
  await schedule(h, { microphone: true, microphoneDeviceId: 'headset' });
  assert.equal(calls, 1, '预约时先试一次麦克风');
  await h.reachStartTime();
  const state = h.engine.state();
  assert.equal(state.phase, 'recording');
  assert.equal(state.microphone, false);
  assert.match(state.issue, /只录了网页声音/);
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
  assert.match(result.issue, /只录了网页声音/);

  const manual = harness({
    acquireMicrophone: async () => {
      throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
    },
  });
  await assert.rejects(
    manual.engine.start({
      streamId: 'test',
      tabId: 1,
      title: 'x',
      microphone: true,
      microphoneDeviceId: 'headset',
    }),
  );
  assert.equal(manual.records.size, 0);
});

test('预约时麦克风就打不开：当场报错，不进入等待', async () => {
  const h = harness({
    acquireMicrophone: async () => {
      throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    },
  });
  await assert.rejects(schedule(h, { microphone: true, microphoneDeviceId: 'headset' }));
  assert.equal(h.engine.state().active, false);
  assert.equal(h.timerCount, 0);
});

test('编码器卡死不触发 onstop：超时后按已写入的部分收尾，停止不会一直挂着', async () => {
  const h = harness({ hangStop: true });
  await start(h, 0);
  h.recorder.ondataavailable({ data: new Blob(['abc']), timecode: 0 });
  const result = await h.engine.stop();
  assert.equal(result.state, 'ready');
  assert.equal(result.bytes, 3);
  assert.match(result.issue, /编码器没有正常结束/);
  assert.equal(h.engine.state().active, false);
  assert.equal(h.track.readyState, 'ended');
  // 超时收尾之后编码器才迟到的数据不再写入。
  h.recorder.ondataavailable({ data: new Blob(['late']), timecode: 0 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal([...h.records.values()][0].bytes, 3);
});

test('编码器停滞后恢复出数据：撤掉停滞提示', async () => {
  const h = harness();
  await start(h, 0);
  const session = h.engine.current;
  session.stallReported = true;
  session.issue = '超过 30 秒没有收到新的录音数据';
  h.recorder.ondataavailable({ data: new Blob(['abc']), timecode: 0 });
  assert.equal(h.engine.state().issue, '');
  await h.engine.stop();
});

test('先接上网页再开麦克风：采集 ID 只在几秒内有效，不能被麦克风耽误', async () => {
  const h = harness({ acquireMicrophone: async () => fakeMicrophone() });
  await h.engine.start({ streamId: 's', tabId: 1, title: 'x', microphone: true });
  assert.deepEqual(h.order, ['tab', 'mic']);
  // 混音时电平取自两路增益，不再把混音输出接回同一个 AudioContext（只建网页、麦克风两个来源）。
  assert.equal(h.sources, 2);
  await h.engine.stop();
  const armed = harness({ acquireMicrophone: async () => fakeMicrophone() });
  await schedule(armed, { microphone: true });
  assert.deepEqual(armed.order, ['tab', 'mic']);
  await armed.engine.stop();
});

test('到点后正在打开麦克风时取消：立即中止，不建录音，释放采集，马上可重录', async () => {
  let calls = 0;
  const h = harness({
    acquireMicrophone: async () => {
      calls++;
      // 第二次（到点正式打开）一直卡住，模拟蓝牙耳机等慢设备。
      if (calls > 1) return new Promise(() => {});
      return fakeMicrophone();
    },
  });
  await schedule(h, { microphone: true });
  await h.reachStartTime();
  assert.equal(h.engine.state().starting, true, '到点后正在打开麦克风');
  const [first, second] = await Promise.all([h.engine.stop(), h.engine.stop()]);
  assert.equal(first.cancelled, true);
  assert.equal(second.cancelled, true);
  assert.equal(h.events.filter((e) => e.type === 'engine-cancelled').length, 1, '只发一次取消通知');
  assert.equal(h.records.size, 0);
  assert.equal(h.engine.state().active, false);
  assert.equal(h.engine.state().starting, false, '取消后立即可再次开始，不用干等麦克风超时');
  assert.equal(h.engine.state().issue, '');
  assert.equal(h.track.readyState, 'ended');
  // 取消后可立刻重新开始普通录音（重新给活音轨）。
  h.track.readyState = 'live';
  const restarted = await h.engine.start({ streamId: 'test', tabId: 1, title: 'x' });
  assert.equal(restarted.phase, 'recording');
  await h.engine.stop();
});

test('定时开始到点麦克风打开了但混音起不来：只录网页并标明；手动开始则报错', async () => {
  const h = harness({ acquireMicrophone: async () => fakeMicrophone(), suspendAudio: true });
  await schedule(h, { microphone: true });
  h.engine.waiting.startAt = Date.now() - 1;
  // 混音最多等 3 秒确认 AudioContext 能运行。
  await h.reachStartTime();
  for (let i = 0; i < 40 && h.engine.state().phase !== 'recording'; i++)
    await new Promise((r) => setTimeout(r, 100));
  const state = h.engine.state();
  assert.equal(state.phase, 'recording');
  assert.equal(state.microphone, false);
  assert.match(state.issue, /只录了网页声音/);
  await h.engine.stop();

  const manual = harness({ acquireMicrophone: async () => fakeMicrophone(), suspendAudio: true });
  await assert.rejects(
    manual.engine.start({ streamId: 's', tabId: 1, title: 'x', microphone: true }),
    /混音/,
  );
});
