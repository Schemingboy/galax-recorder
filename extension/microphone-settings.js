import { $, request, createChannel } from './ui.js';
import { t, trMsg, localizeDocument } from './i18n.js';
localizeDocument();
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
const previewLevel = createChannel('preview-level', 35);
previewLevel(null);
function paint() {
  const locked = busy || active;
  $('preview-section').hidden = permission !== 'granted';
  $('device').disabled = locked || permission !== 'granted';
  $('auto-gain').disabled = locked;
  $('authorize').disabled = locked || (permission === 'granted' && $('device').value === choose);
  $('authorize').textContent =
    permission === 'granted'
      ? t('保存并开启', 'Save & enable')
      : t('允许使用麦克风', 'Allow microphone');
  $('disable').disabled = locked || !snapshot?.microphone;
  $('preview').disabled =
    active || (busy && !finishPreview) || permission !== 'granted' || $('device').value === choose;
  $('preview').toggleAttribute('data-live', !!finishPreview);
  $('preview-time').hidden = !finishPreview;
  $('preview-status').hidden = !finishPreview;
  $('preview').textContent = finishPreview
    ? t('结束试录', 'Stop test')
    : t('试录 10 秒', 'Test 10s');
  $('status').dataset.enabled = String(
    !!snapshot?.microphone && snapshot.microphoneConfigured && permission === 'granted',
  );
  const sameDevice =
    $('device').value === (snapshot?.microphoneDeviceId || '') &&
    $('device').selectedOptions[0]?.textContent === snapshot?.microphoneDeviceLabel;
  $('status').textContent = active
    ? t('录制中 · 停止后可改', 'Recording · Stop to edit')
    : snapshot?.microphone && permission === 'granted'
      ? snapshot.microphoneConfigured
        ? sameDevice
          ? t('已开启', 'Enabled')
          : t('已开启 · ', 'Enabled · ') +
            (snapshot.microphoneDeviceLabel || t('已选麦克风', 'Selected mic'))
        : t('需重新选择设备', 'Select device again')
      : permission === 'denied'
        ? t('已被浏览器阻止', 'Blocked by browser')
        : t('未开启', 'Off');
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
  select.replaceChildren(
    new Option(t('请选择麦克风', 'Select a microphone'), choose),
    new Option(t('跟随系统默认', 'System default'), ''),
  );
  select.options[0].disabled = true;
  for (const device of devices.filter(
    (d) => d.kind === 'audioinput' && !['default', 'communications'].includes(d.deviceId),
  ))
    select.add(new Option(device.label || t('麦克风', 'Microphone'), device.deviceId));
  if (selected !== choose && ![...select.options].some((o) => o.value === selected))
    select.add(new Option(t('所选设备当前不可用', 'Selected device unavailable'), selected));
  select.value = selected;
  if (!draftLoaded) {
    $('auto-gain').checked = snapshot.microphoneAutoGainControl !== false;
    draftLoaded = true;
  }
  paint();
}
function notice(message, tone = 'error') {
  $('notice').textContent = trMsg(message);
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
  $('actual').textContent = t('实际输入 · ', 'Actual input · ') + input.label;
  const state = (value) =>
    value === true
      ? t('开启', 'On')
      : value === false
        ? t('关闭', 'Off')
        : t('浏览器未报告', 'Not reported');
  $('processing').textContent = t(
    `降噪：${state(input.noiseSuppression)} · 回声消除：${state(input.echoCancellation)} · 自动增益：${state(input.autoGainControl)}`,
    `Noise suppression: ${state(input.noiseSuppression)} · Echo cancellation: ${state(input.echoCancellation)} · Auto gain: ${state(input.autoGainControl)}`,
  );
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
  previewLevel(null);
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
      notice(t('已授权，请选择麦克风', 'Allowed. Select a microphone.'), 'success');
      return;
    }
    const info = microphoneInfo(stream),
      deviceId = $('device').value;
    await request('microphone', {
      on: true,
      configured: true,
      deviceId,
      deviceLabel: deviceId ? info.label : t('跟随系统默认', 'System default'),
      autoGainControl: $('auto-gain').checked,
      token: lease,
    });
    notice(t('已保存', 'Saved'), 'success');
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
    if (!mime) throw new Error(t('当前浏览器不支持试录编码', 'Test recording format unsupported.'));
    context = new AudioContext();
    context.resume().catch(() => {});
    for (let i = 0; i < 30 && !disposed && context?.state !== 'running'; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (disposed) return;
    if (context.state !== 'running')
      throw new Error(t('声音处理未启动，请重新试录', 'Audio context did not start. Try again.'));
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
      previewLevel(Math.max(-100, 20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-5)));
      const elapsed = Date.now() - started;
      $('preview-time').textContent =
        '00:' + String(Math.min(10, Math.floor(elapsed / 1000))).padStart(2, '0');
      const hint =
        elapsed < 3000 ? t('先安静 3 秒', 'Stay quiet for 3s') : t('请说一句话', 'Say a sentence');
      if ($('preview-status').textContent !== hint) $('preview-status').textContent = hint;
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
        failure = event.error?.message || t('试录编码失败', 'Test encoding failed');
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
            failure = t(
              '麦克风已断开，请连接后重新试录',
              'Microphone disconnected. Reconnect and retry.',
            );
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
      $('preview-status').textContent = t('试录中断', 'Test interrupted');
      throw new Error(failure);
    }
    const blob = new Blob(chunks, { type: mime });
    if (!blob.size)
      throw new Error(t('试录未收到声音数据，请重试', 'No test audio captured. Try again.'));
    previewUrl = URL.createObjectURL(blob);
    $('playback').src = previewUrl;
    $('playback').hidden = false;
    $('preview-status').textContent = '';
  });
});
for (const id of ['device', 'auto-gain'])
  $(id).addEventListener('change', () => {
    clearPlayback();
    $('actual').hidden = $('processing').hidden = $('processing-details').hidden = true;
    $('preview-status').textContent = '';
    notice(t('尚未保存', 'Unsaved changes'), 'info');
    paint();
  });
$('disable').addEventListener('click', async () => {
  if (busy || active) return;
  busy = true;
  paint();
  try {
    await request('microphone', { on: false });
    clearPlayback();
    notice(t('已关闭麦克风', 'Microphone turned off'), 'success');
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
