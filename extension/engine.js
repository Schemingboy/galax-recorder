import { appendChunk, createSession, getSession, updateSession } from './store.js';
import {
  microphoneConstraints,
  microphoneError,
  microphoneInfo,
  acquireWithTimeout,
} from './microphone.js';
import { SilenceGuard, normalizeSilenceMinutes } from './silence.js';
import { LightTrace } from './light.js';
const CHUNK_MS = 5000;
// 磁盘写不进去时分片留在内存里等恢复；约 1 MB/分钟，这个上限够等 4 小时。
const MAX_QUEUED_BYTES = 256 * 1024 * 1024;
// 积压超过约 30 秒，或已经写入失败过，就在面板上说明。
const BLOCKED_CHUNKS = 6;
const BLOCKED_ISSUE = '磁盘暂时写不进去，录音没有停，恢复后自动补上';
const MAX_RETRY_MS = 10_000;
// 编码器多久不出数据就催一次、再多久就换一个。
const STALL_MS = 30_000;
const RECYCLE_MS = 40_000;
// 连续这么多次换上新编码器都没出数据，才算真的录不下去。
const MAX_RESTARTS = 5;
const errorText = (error) => error?.message || String(error);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const STALL_ISSUE = '超过 30 秒没有收到新的录音数据';
// 定时开始只选钟点，最远就是明天的同一时刻；超过的视为无效输入。
export const MAX_SCHEDULE_MS = 24 * 60 * 60 * 1000;
const tabConstraints = (streamId) => ({
  audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  video: false,
});
// 中断原因的用户可读说明；未列出的内部代号原样显示，便于排查。
const STOP_REASONS = {
  'encoder-error': '编码出错',
  'encoder-stalled': '长时间没有收到录音数据',
  'storage-error': '写入备份失败',
  backpressure: '磁盘写入跟不上',
  'microphone-ended': '麦克风已断开',
  'mix-interrupted': '混音处理中断',
  'startup-error': '启动失败',
};
// 优先 AAC 分片 MP4：停止后整理为 Windows / Mac 双击可放、可拖动的 M4A。
// 浏览器不支持时退回 WebM/Opus，按原样导出。
export const FORMATS = [
  { mime: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a', bitrate: 128000 },
  { mime: 'audio/webm;codecs=opus', extension: 'webm', bitrate: 192000 },
  { mime: 'audio/webm', extension: 'webm', bitrate: 192000 },
];
// 文件名用本机时间，和用户记得的开会时间一致；末尾短编号避免同一分钟重名。
// 前缀为站点名：杜康坊房间为「杜康坊」，其他网页为主机名。
export function recordingName(time, id, extension, label = '杜康坊') {
  const d = new Date(time),
    two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  return `${label}-${stamp}-${id.slice(0, 4)}.${extension}`;
}

export class RecordingEngine {
  constructor({
    notify = () => {},
    acquire = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    acquireMicrophone = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    write = appendChunk,
    stopTimeoutMs = 10_000,
    flushTimeoutMs = 15_000,
    retryMs = 500,
  } = {}) {
    this.notify = notify;
    this.stopTimeoutMs = stopTimeoutMs;
    this.flushTimeoutMs = flushTimeoutMs;
    this.retryMs = retryMs;
    this.firing = null;
    this.acquire = acquire;
    this.acquireMicrophone = acquireMicrophone;
    this.write = write;
    this.current = null;
    this.waiting = null;
    this.starting = false;
    this.lastIssue = '';
  }
  state() {
    const w = this.waiting;
    if (w)
      return {
        active: true,
        phase: 'waiting',
        tabId: w.options.tabId,
        title: w.options.title,
        startAt: w.startAt,
        monitor: w.monitor,
        microphone: !!w.options.microphone,
        silenceStopMinutes: normalizeSilenceMinutes(w.options.silenceStopMinutes),
        issue: '',
      };
    const s = this.current;
    if (!s) return { active: false, starting: this.starting, issue: this.lastIssue };
    return {
      active: true,
      id: s.meta.id,
      tabId: s.meta.tabId,
      title: s.meta.title,
      phase: s.phase,
      startedAt: s.meta.startedAt,
      bytes: s.meta.bytes,
      chunks: s.meta.nextSeq,
      queuedBytes: s.queuedBytes,
      committedAt: s.meta.lastCommittedAt || 0,
      levelDb: s.levelDb,
      lastSoundAt: s.lastSoundAt,
      monitor: s.monitor,
      microphone: !!s.microphoneStream,
      microphoneLabel: s.meta.microphoneLabel || '',
      roomLevelDb: s.roomLevelDb,
      microphoneLevelDb: s.microphoneLevelDb,
      microphoneMuted: !!s.microphoneStream?.getAudioTracks()[0]?.muted,
      silenceStopMinutes: s.silence.minutes,
      silenceRemainingMs: s.silence.remainingMs,
      silenceMonitoring: s.silence.monitoring,
      silenceWaitingForSound: s.silence.waitingForSound,
      issue: s.issue || (this.blocked(s) ? BLOCKED_ISSUE : '') || s.note || '',
      gapCount: s.gaps,
      sourceEnded: s.stream.getTracks().every((t) => t.readyState === 'ended'),
    };
  }
  // 月光只是画面，算不出来也不能影响写入。
  packLight(session) {
    try {
      return session.light.pack();
    } catch {
      return undefined;
    }
  }
  // 面板画月光用的响度，只给它还没拿到的部分。
  light(from) {
    const s = this.current;
    return s ? { id: s.meta.id, ...s.light.since(from) } : { id: null, from: 0, levels: [] };
  }
  // 有将来的开始时间就先接上网页、等到点再写入；否则立即开始。
  // 浏览器只在用户点击时给出采集授权，到点后不能再去取，所以必须现在接上。
  async start(options) {
    if (this.starting || this.current || this.waiting) throw new Error('已有录音正在进行');
    const startAt = Number(options.startAt) || 0;
    if (startAt && startAt > Date.now() + MAX_SCHEDULE_MS) throw new Error('定时开始最远 24 小时');
    this.lastIssue = '';
    if (startAt > Date.now() + 1000) return this.arm(options, startAt);
    return this.begin(options);
  }
  async openMicrophone(deviceId, autoGainControl, signal) {
    let microphoneStream;
    try {
      microphoneStream = await acquireWithTimeout(
        this.acquireMicrophone,
        microphoneConstraints(deviceId, autoGainControl),
        '麦克风',
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      throw microphoneError(error);
    }
    if (!microphoneStream.getAudioTracks().some((t) => t.readyState === 'live')) {
      microphoneStream.getTracks().forEach((t) => t.stop());
      throw new Error('麦克风未提供有效音轨');
    }
    return microphoneStream;
  }
  async openTab(streamId) {
    const stream = await acquireWithTimeout(this.acquire, tabConstraints(streamId), '标签页采集');
    if (!stream.getAudioTracks().some((t) => t.readyState === 'live')) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('标签页未提供有效音轨');
    }
    return stream;
  }
  async arm(options, startAt) {
    this.starting = true;
    let stream;
    try {
      // 采集 ID 只在几秒内有效，先接上网页。
      stream = await this.openTab(options.streamId);
      // 麦克风现在先试一次，有问题当场告诉用户；正式打开留到开始时，等待期间不占用。
      if (options.microphone) {
        const probe = await this.openMicrophone(
          options.microphoneDeviceId,
          options.microphoneAutoGainControl ?? true,
        );
        probe.getTracks().forEach((t) => t.stop());
      }
      if (!FORMATS.some((item) => MediaRecorder.isTypeSupported(item.mime)))
        throw new Error('当前浏览器不支持录音编码');
      const waiting = { options, stream, startAt, monitor: !!options.monitor };
      // 采集会让网页在本机静音；等待期间也按「本机播放」把网页声放出来，和录制时一致。
      try {
        waiting.context = new AudioContext();
        waiting.gain = waiting.context.createGain();
        waiting.gain.gain.value = waiting.monitor ? 1 : 0;
        waiting.context
          .createMediaStreamSource(stream)
          .connect(waiting.gain)
          .connect(waiting.context.destination);
        waiting.context.resume().catch(() => {});
      } catch {
        waiting.context?.close().catch(() => {});
        waiting.context = waiting.gain = null;
      }
      stream.getTracks().forEach((track) =>
        track.addEventListener('ended', () => {
          if (this.waiting === waiting) this.cancel('网页已关闭，定时开始已取消');
        }),
      );
      waiting.timer = setInterval(() => {
        if (Date.now() >= waiting.startAt) this.fire(waiting);
      }, 500);
      this.waiting = waiting;
      this.emit();
      return this.state();
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop());
      throw error;
    } finally {
      this.starting = false;
    }
  }
  // 到点：沿用已接上的网页声音开始写入。麦克风此时打不开就只录网页并标明，
  // 无人值守时至少保住网页声音（2026-12-08 用户决定）。
  // 到点后打开麦克风、启动混音要几秒；这期间用户取消或网页关闭，同样作数（this.firing）。
  fire(waiting) {
    if (this.waiting !== waiting) return;
    this.waiting = null;
    this.firing = waiting;
    waiting.controller = new AbortController();
    clearInterval(waiting.timer);
    waiting.context?.close().catch(() => {});
    waiting.done = this.begin(
      { ...waiting.options, monitor: waiting.monitor, scheduledAt: waiting.startAt },
      waiting.stream,
      waiting.controller.signal,
    )
      .catch((error) => {
        if (waiting.aborted) this.lastIssue = waiting.abortIssue || '';
        else {
          this.lastIssue = '定时开始失败：' + errorText(error);
          this.notifyCancelled(waiting, this.lastIssue);
        }
        this.emit();
      })
      .finally(() => {
        if (this.firing === waiting) this.firing = null;
      });
  }
  cancel(issue = '') {
    const waiting = this.waiting;
    if (!waiting) return null;
    this.waiting = null;
    clearInterval(waiting.timer);
    waiting.stream.getTracks().forEach((t) => t.stop());
    waiting.context?.close().catch(() => {});
    this.lastIssue = issue;
    const result = this.notifyCancelled(waiting, issue);
    this.emit();
    return result;
  }
  notifyCancelled(waiting, issue) {
    const { tabId, restoreMuted, sourceOrigin } = waiting.options;
    const result = { cancelled: true, tabId, restoreMuted: !!restoreMuted, sourceOrigin, issue };
    this.notify({ type: 'engine-cancelled', ...result });
    return result;
  }
  async begin(
    {
      streamId,
      tabId,
      title,
      label,
      monitor = false,
      microphone = false,
      microphoneDeviceId = '',
      microphoneAutoGainControl = true,
      silenceStopMinutes = 0,
      restoreMuted = false,
      sourceOrigin = '',
      scheduledAt = 0,
    },
    preparedStream = null,
    signal = null,
  ) {
    if (this.starting || this.current) throw new Error('已有录音正在进行');
    this.starting = true;
    let stream = preparedStream,
      microphoneStream,
      mixContext,
      mixedStream,
      session,
      meta,
      note = '';
    const checkAborted = () => {
      if (signal?.aborted) throw new Error('定时开始已取消');
    };
    try {
      // 采集 ID 只在几秒内有效，先接上网页，再开麦克风。
      stream ||= await this.openTab(streamId);
      if (microphone) {
        try {
          microphoneStream = await this.openMicrophone(
            microphoneDeviceId,
            microphoneAutoGainControl,
            signal,
          );
        } catch (error) {
          checkAborted();
          // 手动开始时用户就在面前，失败就不开始；定时开始时只录网页并标明。
          if (!scheduledAt) throw error;
          note = '麦克风没有打开，本场只录了网页声音（' + errorText(error) + '）';
        }
      }
      checkAborted();
      if (!stream.getAudioTracks().some((t) => t.readyState === 'live'))
        throw new Error('标签页未提供有效音轨');
      let mixNodes;
      if (microphoneStream) {
        try {
          mixContext = new AudioContext();
          // 自动播放受限时 resume() 可能一直等待；检查实际状态，避免启动卡住。
          mixContext.resume().catch(() => {});
          for (let i = 0; i < 30 && !signal?.aborted && mixContext.state !== 'running'; i++)
            await new Promise((resolve) => setTimeout(resolve, 100));
          checkAborted();
          if (mixContext.state !== 'running')
            throw new Error('浏览器未允许混音处理，请重新点击录制');
          const destination = mixContext.createMediaStreamDestination();
          const room = mixContext.createMediaStreamSource(stream),
            mic = mixContext.createMediaStreamSource(microphoneStream);
          const roomGain = mixContext.createGain(),
            micGain = mixContext.createGain();
          // 每路预留约 6 dB，避免两路满幅输入叠加后削波。
          roomGain.gain.value = 0.5;
          micGain.gain.value = 0.5;
          room.connect(roomGain).connect(destination);
          mic.connect(micGain).connect(destination);
          mixedStream = destination.stream;
          mixNodes = { room, mic, roomGain, micGain, destination };
        } catch (error) {
          checkAborted();
          // 定时开始时混音起不来，与麦克风打不开同样处理：只录网页并标明。
          if (!scheduledAt) throw error;
          microphoneStream.getTracks().forEach((t) => t.stop());
          microphoneStream = null;
          await mixContext?.close().catch(() => {});
          mixContext = null;
          note = '麦克风没有接入（' + errorText(error) + '），本场只录了网页声音';
        }
      }
      checkAborted();
      const format = FORMATS.find((item) => MediaRecorder.isTypeSupported(item.mime));
      if (!format) throw new Error('当前浏览器不支持录音编码');
      const mime = format.mime;
      const now = Date.now(),
        id = crypto.randomUUID();
      meta = await createSession({
        id,
        tabId,
        title: String(title || '网页').slice(0, 160),
        startedAt: now,
        name: recordingName(now, id, format.extension, label || undefined),
        state: 'recording',
        mime,
        bytes: 0,
        nextSeq: 0,
        exportState: 'none',
        issue: note,
        gapCount: 0,
        restoreMuted: !!restoreMuted,
        sourceOrigin: String(sourceOrigin || ''),
        scheduledAt: scheduledAt || 0,
        microphone: !!microphoneStream,
        microphoneLabel: microphoneStream?.getAudioTracks()[0]?.label || '',
        microphoneSettings: microphoneStream ? microphoneInfo(microphoneStream) : null,
        silenceStopMinutes: normalizeSilenceMinutes(silenceStopMinutes),
      });
      session = {
        meta,
        stream,
        microphoneStream,
        mixedStream,
        mixNodes,
        context: mixContext,
        format,
        recorder: null,
        // 已经用过几个编码器；restarts 是上次出数据之后连续重启的次数。
        encoders: 0,
        restarts: 0,
        recovered: 0,
        encoderIssue: '',
        writeFailed: false,
        phase: 'recording',
        queue: Promise.resolve(),
        queuedBytes: 0,
        queuedChunks: 0,
        nextSeq: 0,
        levelDb: null,
        roomLevelDb: null,
        microphoneLevelDb: null,
        lastSoundAt: 0,
        lastDataAt: now,
        gaps: 0,
        monitor: !!monitor,
        issue: '',
        // 不影响录音继续的说明（如定时开始时麦克风没打开），与中断原因分开保存。
        note,
        failed: false,
        silence: new SilenceGuard(silenceStopMinutes),
        light: new LightTrace(),
      };
      this.current = session;
      session.stopped = new Promise((resolve) => {
        session.resolveStopped = resolve;
      });
      stream.getTracks().forEach((track) =>
        track.addEventListener('ended', () => {
          this.stop('source-ended').catch(() => {});
        }),
      );
      microphoneStream?.getTracks().forEach((track) =>
        track.addEventListener('ended', () => {
          if (session.phase !== 'recording') return;
          session.issue = '麦克风已断开，已停止录制并保留已录内容';
          this.stop('microphone-ended').catch(() => {});
        }),
      );
      this.setupMeter(session);
      if (microphoneStream) {
        session.context.addEventListener('statechange', () => {
          if (session.phase !== 'recording' || session.context.state === 'running') return;
          session.issue = '混音处理已中断，已停止录制并保留已录内容';
          this.stop('mix-interrupted').catch(() => {});
        });
      }
      if (!stream.getAudioTracks().some((t) => t.readyState === 'live'))
        throw new Error('标签页音轨在启动时已结束');
      if (
        microphoneStream &&
        !microphoneStream.getAudioTracks().some((t) => t.readyState === 'live')
      )
        throw new Error('麦克风在启动时已断开');
      this.openRecorder(session);
      session.watchdog = setInterval(() => this.watch(session), 2000);
      this.emit();
      return this.state();
    } catch (error) {
      if (session) {
        session.phase = 'stopping';
        clearInterval(session.watchdog);
        clearInterval(session.meter);
      }
      stream?.getTracks().forEach((t) => t.stop());
      microphoneStream?.getTracks().forEach((t) => t.stop());
      mixedStream?.getTracks().forEach((t) => t.stop());
      await (session?.context || mixContext)?.close().catch(() => {});
      if (session) {
        await updateSession(session.meta.id, {
          state: 'failed',
          issue: errorText(error),
          endedAt: Date.now(),
        }).catch(() => {});
      } else if (meta)
        await updateSession(meta.id, {
          state: 'failed',
          issue: errorText(error),
          endedAt: Date.now(),
        }).catch(() => {});
      this.current = null;
      throw error;
    } finally {
      this.starting = false;
    }
  }
  // 每次都用同一组音源新建编码器；重启后的第一片要标出来，整理成品时分段读。
  openRecorder(session) {
    const recorder = new MediaRecorder(session.mixedStream || session.stream, {
      mimeType: session.meta.mime,
      audioBitsPerSecond: session.format.bitrate,
    });
    let restarted = session.encoders > 0;
    recorder.ondataavailable = (event) => {
      if (recorder !== session.recorder || !event.data?.size) return;
      this.enqueue(session, event, restarted);
      restarted = false;
    };
    // 浏览器报错后还会交出最后一片，再触发 onstop；等 onstop 再处理，才不会丢这一片。
    recorder.onerror = (event) => {
      if (recorder === session.recorder) session.encoderIssue = errorText(event.error);
    };
    recorder.onstop = () => {
      if (recorder !== session.recorder) return;
      if (session.phase === 'recording') this.restartRecorder(session);
      else this.finish(session).then(session.resolveStopped, session.resolveStopped);
    };
    session.recorder = recorder;
    recorder.start(CHUNK_MS);
    session.encoders++;
    session.lastDataAt = Date.now();
  }
  // 编码器自己停了。网页（和麦克风）声音还在就换一个接着录，写进同一场录音；
  // 声音来源没了、或怎么换都不出数据，才真的停。
  async restartRecorder(session) {
    if (session.phase !== 'recording' || session.restarting) return;
    const live = (stream) => stream.getAudioTracks().some((t) => t.readyState === 'live');
    if (!live(session.stream)) return this.stop('source-ended').catch(() => {});
    if (session.microphoneStream && !live(session.microphoneStream))
      return this.stop('microphone-ended').catch(() => {});
    const fail = () => {
      session.issue = '编码失败：' + (session.encoderIssue || '长时间没有收到录音数据');
      return this.stop('encoder-error').catch(() => {});
    };
    // 只有分片 MP4 能把两段编码接成一个文件；退回 WebM 的老浏览器仍按中断收尾。
    if (!/^audio\/mp4/.test(session.meta.mime)) return fail();
    session.restarting = true;
    try {
      while (session.phase === 'recording') {
        if (session.restarts >= MAX_RESTARTS) return fail();
        if (session.restarts) await pause(this.retryMs * 2 ** (session.restarts - 1));
        if (session.phase !== 'recording') return;
        session.restarts++;
        try {
          this.openRecorder(session);
          return;
        } catch (error) {
          session.encoderIssue = errorText(error);
        }
      }
    } finally {
      session.restarting = false;
    }
  }
  watch(session) {
    if (session.phase !== 'recording' || session.restarting) return;
    const idle = Date.now() - session.lastDataAt;
    if (idle > STALL_MS && !session.stallReported) {
      session.stallReported = true;
      session.issue = STALL_ISSUE;
      this.emit();
      try {
        session.recorder.requestData();
      } catch {}
    }
    if (idle <= RECYCLE_MS) return;
    const recorder = session.recorder;
    const abandon = () => {
      if (session.recorder !== recorder || session.phase !== 'recording') return;
      session.recorder = null;
      this.restartRecorder(session);
    };
    // 先正常停一次，让它交出手里的数据；停不下来再丢开。
    session.lastDataAt = Date.now();
    try {
      recorder.stop();
      setTimeout(abandon, 3000);
    } catch {
      abandon();
    }
  }
  blocked(session) {
    return session.writeFailed || session.queuedChunks > BLOCKED_CHUNKS;
  }
  // 写不进磁盘就一直重试，直到写进去；分片留在内存里，顺序不乱、一片不丢。
  async commit(session, seq, data, capturedAt, timecode, restarted) {
    for (let attempt = 0; ; attempt++) {
      try {
        if (attempt) {
          // 上次报错也可能其实已经写成；以账本为准，避免重复写同一片。
          const saved = await getSession(session.meta.id);
          if (saved?.nextSeq === seq + 1) {
            session.writeFailed = false;
            return saved;
          }
        }
        const meta = await this.write(
          session.meta.id,
          seq,
          data,
          capturedAt,
          timecode,
          restarted,
          this.packLight(session),
        );
        session.writeFailed = false;
        return meta;
      } catch (error) {
        if (error?.permanent) throw error;
        session.writeFailed = true;
        this.emit();
        await pause(Math.min(MAX_RETRY_MS, this.retryMs * 2 ** attempt));
      }
    }
  }
  setupMeter(session) {
    try {
      session.context ||= new AudioContext();
      session.analyser = session.context.createAnalyser();
      session.analyser.fftSize = 2048;
      session.gain = session.context.createGain();
      session.gain.gain.value = session.monitor ? 1 : 0;
      if (session.mixNodes) {
        // 混音时总电平直接取两路增益之和，不把混音输出再接回同一个 AudioContext。
        session.mixNodes.roomGain.connect(session.analyser);
        session.mixNodes.micGain.connect(session.analyser);
      } else {
        session.source = session.context.createMediaStreamSource(session.stream);
        session.source.connect(session.analyser);
      }
      // 只监听网页声音，本机麦克风不连接扬声器。
      session.monitorSource = session.mixNodes?.room || session.source;
      session.monitorSource.connect(session.gain).connect(session.context.destination);
      if (session.microphoneStream) {
        session.roomAnalyser = session.context.createAnalyser();
        session.roomAnalyser.fftSize = 2048;
        session.microphoneAnalyser = session.context.createAnalyser();
        session.microphoneAnalyser.fftSize = 2048;
        session.mixNodes.room.connect(session.roomAnalyser);
        session.mixNodes.mic.connect(session.microphoneAnalyser);
      }
      session.context.resume().catch(() => {});
      const samples = new Float32Array(2048);
      session.meter = setInterval(() => {
        if (session.phase !== 'recording') return;
        // 只供画面使用，出错也不能碰到录音。用上一次读数，晚 250 毫秒不影响每 4 秒一格的光。
        try {
          session.light.observe(session.levelDb, performance.now());
        } catch {}
        if (session.context.state !== 'running') {
          session.levelDb = session.roomLevelDb = session.microphoneLevelDb = null;
          session.silence.reset();
          return;
        }
        try {
          const read = (analyser) => {
            analyser.getFloatTimeDomainData(samples);
            let sum = 0;
            for (const value of samples) sum += value * value;
            return Math.max(-100, 20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-5));
          };
          session.levelDb = read(session.analyser);
          session.roomLevelDb = session.roomAnalyser ? read(session.roomAnalyser) : session.levelDb;
          session.microphoneLevelDb = session.microphoneAnalyser
            ? read(session.microphoneAnalyser)
            : null;
          if (Math.max(session.roomLevelDb, session.microphoneLevelDb ?? -100) > -60)
            session.lastSoundAt = Date.now();
          const levels = session.microphoneStream
            ? [session.roomLevelDb, session.microphoneLevelDb]
            : [session.roomLevelDb];
          const tracks = [
            ...session.stream.getAudioTracks(),
            ...(session.microphoneStream?.getAudioTracks() || []),
          ];
          const valid = tracks.every((track) => track.readyState === 'live' && !track.muted);
          if (session.silence.observe(valid ? levels : null, performance.now()))
            this.stop('silence-timeout').catch(() => {});
        } catch {
          session.levelDb = session.roomLevelDb = session.microphoneLevelDb = null;
          session.silence.reset();
        }
      }, 250);
    } catch (error) {
      session.levelDb = null;
      if (session.microphoneStream) throw error;
    }
  }
  async setMonitor(on) {
    const waiting = this.waiting;
    if (waiting) {
      if (!waiting.gain) throw new Error('本机播放不可用');
      if (on) await waiting.context.resume();
      waiting.monitor = !!on;
      waiting.gain.gain.value = on ? 1 : 0;
      this.emit();
      return this.state();
    }
    const session = this.current;
    if (!session) throw new Error('当前没有录音');
    if (!session.context || !session.gain) throw new Error('监听不可用；录音仍继续');
    if (on) {
      await session.context.resume();
      if (session.context.state !== 'running') throw new Error('浏览器未允许声音监听；录音仍继续');
    }
    session.monitor = !!on;
    session.gain.gain.value = on ? 1 : 0;
    this.emit();
    return this.state();
  }
  enqueue(session, event, restarted = false) {
    // 超时收尾后编码器才迟到的数据不再写入：录音已按已提交的部分结束。
    if (!event.data?.size || session.failed || session.recorderAbandoned) return;
    const now = Date.now(),
      seq = session.nextSeq++;
    if (now - session.lastDataAt > CHUNK_MS * 3) session.gaps++;
    session.lastDataAt = now;
    if (restarted) session.recovered++;
    session.restarts = 0;
    // 编码器短暂停滞后恢复：撤掉停滞提示。
    if (session.stallReported) {
      session.stallReported = false;
      if (session.issue === STALL_ISSUE) session.issue = '';
    }
    session.queuedBytes += event.data.size;
    session.queuedChunks++;
    session.queue = session.queue.then(async () => {
      try {
        if (!session.failed) {
          session.meta = await this.commit(
            session,
            seq,
            event.data,
            now,
            event.timecode || 0,
            restarted,
          );
          this.emit();
        }
      } catch (error) {
        session.failed = true;
        session.issue = '写入失败：' + errorText(error);
        this.stop('storage-error').catch(() => {});
        this.emit();
      } finally {
        session.queuedBytes -= event.data.size;
        session.queuedChunks--;
      }
    });
    if (session.queuedBytes > MAX_QUEUED_BYTES) {
      session.issue = '磁盘长时间写不进去，已停止录制，备份还在';
      this.stop('backpressure').catch(() => {});
    }
  }
  async stop(reason = 'user') {
    // 还在等开始时间：停止＝取消预约，没有录音需要保存。
    const cancelIssue = reason === 'source-ended' ? '网页已关闭，定时开始已取消' : '';
    if (this.waiting) return this.cancel(cancelIssue);
    // 已到点、正在打开麦克风或混音：立即中止等待并等清理结束，取消后可马上重新开始。
    if (this.firing && !this.current) {
      const waiting = this.firing;
      const first = !waiting.aborted;
      waiting.aborted = true;
      waiting.abortIssue ||= cancelIssue;
      waiting.controller?.abort();
      await waiting.done;
      return first
        ? this.notifyCancelled(waiting, waiting.abortIssue)
        : {
            cancelled: true,
            tabId: waiting.options.tabId,
            restoreMuted: !!waiting.options.restoreMuted,
            sourceOrigin: waiting.options.sourceOrigin,
            issue: waiting.abortIssue,
          };
    }
    const session = this.current;
    if (!session) return null;
    if (session.phase === 'stopping') return this.settled(session);
    session.phase = 'stopping';
    session.reason = reason;
    if (!['user', 'silence-timeout'].includes(reason) && !session.issue)
      session.issue =
        reason === 'source-ended'
          ? '网页已关闭或不再提供声音'
          : '录音中断：' + (STOP_REASONS[reason] || reason);
    this.emit();
    const finishNow = () =>
      this.finish(session).then(session.resolveStopped, session.resolveStopped);
    try {
      if (session.recorder && session.recorder.state !== 'inactive') session.recorder.stop();
      else finishNow();
    } catch {
      finishNow();
    }
    // 编码器卡死时可能永远等不到 onstop；超时就按已提交的部分收尾，不让停止一直挂着。
    session.stopTimer = setTimeout(() => {
      if (session.finishing) return;
      session.recorderAbandoned = true;
      session.issue ||= '编码器没有正常结束，已按已写入的部分收尾';
      finishNow();
    }, this.stopTimeoutMs);
    return this.settled(session);
  }
  // 磁盘还写不进去时收尾会一直等着补写；不让点停止的人跟着等。写完后照常通知后台保存。
  settled(session) {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ ...session.meta, state: 'stopping', pending: true }),
        this.flushTimeoutMs,
      );
    });
    return Promise.race([session.stopped, late]).finally(() => clearTimeout(timer));
  }
  async finish(session) {
    if (session.finishing) return session.finishing;
    session.finishing = (async () => {
      clearTimeout(session.stopTimer);
      clearInterval(session.watchdog);
      clearInterval(session.meter);
      // onstop 在最后一次 dataavailable 之后触发，声音已收全，先放开网页和麦克风；
      // 再等最后一片也提交完成。
      session.stream.getTracks().forEach((t) => t.stop());
      session.microphoneStream?.getTracks().forEach((t) => t.stop());
      session.mixedStream?.getTracks().forEach((t) => t.stop());
      await session.context?.close().catch(() => {});
      await session.queue;
      const resumed = session.recovered
        ? `编码器中断过 ${session.recovered} 次，已自动接上，中间可能缺几秒`
        : '';
      const changes = {
        state: session.failed
          ? 'failed'
          : session.reason && !['user', 'silence-timeout'].includes(session.reason)
            ? 'interrupted'
            : 'ready',
        endedAt: Date.now(),
        issue: [session.note, resumed, session.issue].filter(Boolean).join('；'),
        gapCount: session.gaps,
        light: this.packLight(session),
        stopReason: session.reason || 'user',
      };
      if (!session.meta.bytes) {
        changes.state = 'failed';
        changes.issue ||= '没有录到可保存的音频';
      }
      try {
        session.meta = await updateSession(session.meta.id, changes);
      } catch (error) {
        session.issue += '；状态写入失败：' + errorText(error);
      }
      if (this.current === session) this.current = null;
      this.notify({ type: 'engine-stopped', sessionId: session.meta.id, issue: session.issue });
      return { ...session.meta, ...changes };
    })();
    return session.finishing;
  }
  emit() {
    this.notify({ type: 'engine-state', state: this.state() });
  }
}
