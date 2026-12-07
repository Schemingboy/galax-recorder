import { appendChunk, createSession, updateSession } from './store.js';
import {
  microphoneConstraints,
  microphoneError,
  microphoneInfo,
  acquireWithTimeout,
} from './microphone.js';
import { SilenceGuard, normalizeSilenceMinutes } from './silence.js';
const CHUNK_MS = 5000;
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const MAX_QUEUED_CHUNKS = 12;
const errorText = (error) => error?.message || String(error);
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
  } = {}) {
    this.notify = notify;
    this.acquire = acquire;
    this.acquireMicrophone = acquireMicrophone;
    this.write = write;
    this.current = null;
    this.starting = false;
  }
  state() {
    const s = this.current;
    if (!s) return { active: false, starting: this.starting };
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
      issue: s.issue || '',
      gapCount: s.gaps,
      sourceEnded: s.stream.getTracks().every((t) => t.readyState === 'ended'),
    };
  }
  async start({
    streamId,
    tabId,
    title,
    label,
    monitor = false,
    microphone = false,
    microphoneDeviceId = '',
    microphoneAutoGainControl = true,
    silenceStopMinutes = 0,
  }) {
    if (this.starting || this.current) throw new Error('已有录音正在进行');
    this.starting = true;
    let stream, microphoneStream, mixContext, mixedStream, session, meta;
    try {
      if (microphone) {
        try {
          microphoneStream = await acquireWithTimeout(
            this.acquireMicrophone,
            microphoneConstraints(microphoneDeviceId, microphoneAutoGainControl),
            '麦克风',
          );
        } catch (error) {
          throw microphoneError(error);
        }
        if (!microphoneStream.getAudioTracks().some((t) => t.readyState === 'live'))
          throw new Error('麦克风未提供有效音轨');
      }
      stream = await acquireWithTimeout(
        this.acquire,
        {
          audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
          video: false,
        },
        '标签页采集',
      );
      if (!stream.getAudioTracks().some((t) => t.readyState === 'live'))
        throw new Error('标签页未提供有效音轨');
      let mixNodes;
      if (microphoneStream) {
        mixContext = new AudioContext();
        // 自动播放受限时 resume() 可能一直等待；检查实际状态，避免启动卡住。
        mixContext.resume().catch(() => {});
        for (let i = 0; i < 30 && mixContext.state !== 'running'; i++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        if (mixContext.state !== 'running') throw new Error('浏览器未允许混音处理，请重新点击录制');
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
      }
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
        issue: '',
        gapCount: 0,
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
        recorder: new MediaRecorder(mixedStream || stream, {
          mimeType: mime,
          audioBitsPerSecond: format.bitrate,
        }),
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
        failed: false,
        silence: new SilenceGuard(silenceStopMinutes),
      };
      this.current = session;
      session.stopped = new Promise((resolve) => {
        session.resolveStopped = resolve;
      });
      session.recorder.ondataavailable = (event) => this.enqueue(session, event);
      session.recorder.onerror = (event) => {
        session.issue = '编码失败：' + errorText(event.error);
        this.stop('encoder-error').catch(() => {});
      };
      session.recorder.onstop = () => {
        this.finish(session).then(session.resolveStopped, session.resolveStopped);
      };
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
      session.recorder.start(CHUNK_MS);
      session.watchdog = setInterval(() => {
        if (session.phase !== 'recording') return;
        const idle = Date.now() - session.lastDataAt;
        if (idle > 30000 && !session.stallReported) {
          session.stallReported = true;
          session.issue = '超过 30 秒没有收到新的录音数据';
          this.emit();
          try {
            session.recorder.requestData();
          } catch {}
        }
        if (idle > 60000) this.stop('encoder-stalled').catch(() => {});
      }, 2000);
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
  setupMeter(session) {
    try {
      session.context ||= new AudioContext();
      session.source = session.context.createMediaStreamSource(
        session.mixedStream || session.stream,
      );
      session.analyser = session.context.createAnalyser();
      session.analyser.fftSize = 2048;
      session.gain = session.context.createGain();
      session.gain.gain.value = session.monitor ? 1 : 0;
      session.source.connect(session.analyser);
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
  enqueue(session, event) {
    if (!event.data?.size || session.failed) return;
    const now = Date.now(),
      seq = session.nextSeq++;
    if (now - session.lastDataAt > CHUNK_MS * 3) session.gaps++;
    session.lastDataAt = now;
    session.queuedBytes += event.data.size;
    session.queuedChunks++;
    session.queue = session.queue.then(async () => {
      try {
        if (!session.failed) {
          session.meta = await this.write(
            session.meta.id,
            seq,
            event.data,
            now,
            event.timecode || 0,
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
    if (session.queuedBytes > MAX_QUEUED_BYTES || session.queuedChunks > MAX_QUEUED_CHUNKS) {
      session.issue = '磁盘写入持续落后，已停止录制，备份还在';
      this.stop('backpressure').catch(() => {});
    }
  }
  async stop(reason = 'user') {
    const session = this.current;
    if (!session) return null;
    if (session.phase === 'stopping') return session.stopped;
    session.phase = 'stopping';
    session.reason = reason;
    if (!['user', 'silence-timeout'].includes(reason) && !session.issue)
      session.issue =
        reason === 'source-ended'
          ? '网页已关闭或不再提供声音'
          : '录音中断：' + (STOP_REASONS[reason] || reason);
    this.emit();
    if (session.recorder.state !== 'inactive') session.recorder.stop();
    else this.finish(session).then(session.resolveStopped, session.resolveStopped);
    return session.stopped;
  }
  async finish(session) {
    if (session.finishing) return session.finishing;
    session.finishing = (async () => {
      clearInterval(session.watchdog);
      clearInterval(session.meter);
      // onstop 在最后一次 dataavailable 之后触发，必须等最后一片也提交完成。
      await session.queue;
      session.stream.getTracks().forEach((t) => t.stop());
      session.microphoneStream?.getTracks().forEach((t) => t.stop());
      session.mixedStream?.getTracks().forEach((t) => t.stop());
      await session.context?.close().catch(() => {});
      const changes = {
        state: session.failed
          ? 'failed'
          : session.reason && !['user', 'silence-timeout'].includes(session.reason)
            ? 'interrupted'
            : 'ready',
        endedAt: Date.now(),
        issue: session.issue,
        gapCount: session.gaps,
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
