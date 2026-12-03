import { $, request } from './ui.js';
import {
  microphoneConstraints,
  microphoneError,
  microphoneInfo,
  acquireWithTimeout,
} from './microphone.js';
let busy = false,
  active = false,
  permission = 'prompt',
  snapshot,
  disposed = false,
  draftLoaded = false;
let stream, context, recorder, timer, meterTimer, previewUrl, lease, controller, finishPreview;
const choose = '__choose__';
function paint() {
  const locked = busy || active;
  $('preview-section').hidden = permission !== 'granted';
  $('device').disabled = locked || permission !== 'granted';
  $('auto-gain').disabled = locked;
  $('authorize').disabled = locked || (permission === 'granted' && $('device').value === choose);
  $('authorize').textContent = permission === 'granted' ? '保存并开启' : '允许使用麦克风';
  $('default-note').hidden = permission !== 'granted' || $('device').value !== '';
  $('disable').disabled = locked || !snapshot?.microphone;
  $('preview').disabled =
    active || (busy && !finishPreview) || permission !== 'granted' || $('device').value === choose;
  $('preview').textContent = finishPreview ? '结束试录' : '试录 10 秒';
  $('status').dataset.enabled = String(snapshot?.microphone && permission === 'granted');
  $('status').textContent = active
    ? '录制中，停止后可更改'
    : snapshot?.microphone && permission === 'granted'
      ? snapshot.microphoneConfigured
        ? '已开启 · ' + (snapshot.microphoneDeviceLabel || '已选麦克风')
        : '请重新选择麦克风并保存'
      : permission === 'denied'
        ? '麦克风被阻止，请在浏览器网站设置中允许'
        : '我的声音未开启';
}
async function refresh() {
  const result = await navigator.permissions.query({ name: 'microphone' });
  permission = result.state;
  snapshot = await request('status');
  active = !!(snapshot.state.active || snapshot.state.starting);
  const devices = permission === 'granted' ? await navigator.mediaDevices.enumerateDevices() : [];
  if (disposed) return;
  const selected = draftLoaded
    ? $('device').value
    : snapshot.microphoneConfigured
      ? snapshot.microphoneDeviceId || ''
      : choose;
  const select = $('device');
  select.replaceChildren(new Option('请选择麦克风', choose), new Option('跟随系统默认', ''));
  select.options[0].disabled = true;
  for (const device of devices.filter(
    (d) => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId),
  ))
    select.add(new Option(device.label || '麦克风', device.deviceId));
  if (selected !== choose && ![...select.options].some((o) => o.value === selected))
    select.add(new Option('所选设备当前不可用', selected));
  select.value = selected;
  if (!draftLoaded) {
    $('auto-gain').checked = snapshot.microphoneAutoGainControl !== false;
    draftLoaded = true;
  }
  paint();
}
function notice(message, tone = 'error') {
  $('notice').textContent = message;
  $('notice').dataset.tone = tone;
  $('notice').hidden = !message;
}
function clearPlayback() {
  $('playback').pause();
  $('playback').removeAttribute('src');
  $('playback').load();
  $('playback').hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
}
function showInfo(input) {
  $('actual').textContent = '实际输入 · ' + input.label;
  const state = (value) => (value === true ? '开启' : value === false ? '关闭' : '浏览器未报告');
  $('processing').textContent =
    `降噪：${state(input.noiseSuppression)} · 回声消除：${state(input.echoCancellation)} · 自动增益：${state(input.autoGainControl)}`;
  $('actual').hidden = $('processing').hidden = $('processing-details').hidden = false;
}
function releaseMedia() {
  clearTimeout(timer);
  clearInterval(meterTimer);
  timer = meterTimer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  context?.close().catch(() => {});
  context = null;
  $('preview-level').value = -100;
}
async function withMicrophone(fn) {
  if (busy || active || disposed) return;
  busy = true;
  notice('');
  clearPlayback();
  controller = new AbortController();
  paint();
  try {
    lease = await request('microphone-preview-start');
    if (disposed) throw new Error('麦克风已取消');
    stream = await acquireWithTimeout(
      (c) => navigator.mediaDevices.getUserMedia(c),
      microphoneConstraints(
        $('device').value === choose ? '' : $('device').value,
        $('auto-gain').checked,
      ),
      '麦克风',
      controller.signal,
    );
    if (disposed) throw new Error('麦克风已取消');
    if (!stream.getAudioTracks().some((t) => t.readyState === 'live'))
      throw new Error('麦克风未提供有效音轨');
    showInfo(microphoneInfo(stream));
    await fn();
  } catch (error) {
    if (!disposed) notice(microphoneError(error).message);
  } finally {
    releaseMedia();
    finishPreview = null;
    recorder = null;
    controller = null;
    const token = lease;
    lease = null;
    if (token) await request('microphone-preview-end', { token }).catch(() => {});
    busy = false;
    if (!disposed) await refresh().catch((error) => notice(error.message));
  }
}
$('authorize').addEventListener('click', () =>
  withMicrophone(async () => {
    if ($('device').value === choose) {
      notice('已授权，请选择耳机麦克风，再保存或试录。', 'success');
      return;
    }
    const info = microphoneInfo(stream),
      deviceId = $('device').value;
    await request('microphone', {
      on: true,
      configured: true,
      deviceId,
      deviceLabel: deviceId ? info.label : '跟随系统默认',
      autoGainControl: $('auto-gain').checked,
      token: lease,
    });
    notice('已保存，下次录制使用这些设置。', 'success');
  }),
);
$('preview').addEventListener('click', () => {
  if (finishPreview) {
    finishPreview();
    return;
  }
  withMicrophone(async () => {
    const chunks = [],
      input = stream;
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    if (!mime) throw new Error('当前浏览器不支持试录编码');
    context = new AudioContext();
    context.resume().catch(() => {});
    for (let i = 0; i < 30 && !disposed && context?.state !== 'running'; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (disposed) return;
    if (context.state !== 'running') throw new Error('声音处理未启动，请重新试录');
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(input).connect(analyser);
    // 不连接扬声器，全部输入音轨停止后才允许回听。
    const samples = new Float32Array(2048),
      started = Date.now();
    const update = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += value * value;
      $('preview-level').value = Math.max(
        -100,
        20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-5),
      );
      $('preview-status').textContent =
        Date.now() - started < 3000 ? '试录中 · 先安静 3 秒' : '试录中 · 请说一句话';
    };
    recorder = new MediaRecorder(input, { mimeType: mime });
    let failure = '';
    await new Promise((resolve, reject) => {
      const current = recorder;
      current.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      current.onstop = resolve;
      current.onerror = (event) => {
        failure = event.error?.message || '试录编码失败';
        finishPreview();
      };
      finishPreview = () => {
        clearTimeout(timer);
        clearInterval(meterTimer);
        if (current.state !== 'inactive') current.stop();
        releaseMedia();
      };
      for (const track of input.getTracks())
        track.addEventListener(
          'ended',
          () => {
            failure = '麦克风已断开，请连接后重新试录';
            finishPreview?.();
          },
          { once: true },
        );
      try {
        current.start();
        update();
        meterTimer = setInterval(update, 150);
        timer = setTimeout(() => finishPreview?.(), 10000);
        paint();
      } catch (error) {
        reject(error);
      }
    });
    releaseMedia();
    if (disposed) return;
    if (failure) {
      $('preview-status').textContent = '试录中断';
      throw new Error(failure);
    }
    const blob = new Blob(chunks, { type: mime });
    if (!blob.size) throw new Error('试录未收到声音数据，请重试');
    previewUrl = URL.createObjectURL(blob);
    $('playback').src = previewUrl;
    $('playback').hidden = false;
    $('preview-status').textContent = '试录完成';
  });
});
for (const id of ['device', 'auto-gain'])
  $(id).addEventListener('change', () => {
    clearPlayback();
    $('actual').hidden = $('processing').hidden = $('processing-details').hidden = true;
    $('preview-status').textContent = '先安静 3 秒，再说一句话。';
    notice('设置尚未保存，可先试录。', 'info');
    paint();
  });
$('disable').addEventListener('click', async () => {
  if (busy || active) return;
  busy = true;
  paint();
  try {
    await request('microphone', { on: false });
    clearPlayback();
    notice('已关闭我的声音。', 'success');
  } catch (error) {
    notice(error.message);
  } finally {
    busy = false;
    await refresh().catch((error) => notice(error.message));
  }
});
$('library').addEventListener('click', () => request('open-library'));
window.addEventListener(
  'pagehide',
  () => {
    disposed = true;
    controller?.abort();
    finishPreview?.();
    releaseMedia();
    clearPlayback();
    if (lease) request('microphone-preview-end', { token: lease }).catch(() => {});
  },
  { once: true },
);
navigator.mediaDevices.addEventListener('devicechange', () => {
  if (!busy) refresh().catch((error) => notice(error.message));
});
window.addEventListener('focus', () => {
  if (!busy) refresh().catch((error) => notice(error.message));
});
await refresh().catch((error) => notice(error.message));
