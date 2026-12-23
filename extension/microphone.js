import { t, trMsg } from './i18n.js';
export const microphoneConstraints = (deviceId, autoGainControl = true) => ({
  audio: {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: !!autoGainControl,
    channelCount: 1,
  },
  video: false,
});

export function microphoneError(error) {
  const messages = {
    NotAllowedError: t(
      '麦克风未获授权，请打开麦克风设置允许访问',
      'Microphone permission denied. Allow access in microphone settings.',
    ),
    NotFoundError: t(
      '未找到麦克风，请连接设备后重试',
      'No microphone found. Connect a device and retry.',
    ),
    NotReadableError: t(
      '麦克风无法打开，请检查设备是否被独占',
      'Could not open microphone. Check if another app is using it.',
    ),
    OverconstrainedError: t(
      '所选麦克风不可用，请在麦克风设置中重新选择',
      'Selected microphone is unavailable. Pick another device in settings.',
    ),
  };
  const fallback = trMsg('麦克风启动失败：' + (error?.message || String(error)));
  return new Error(messages[error?.name] || fallback);
}

export function microphoneInfo(stream) {
  const track = stream.getAudioTracks()[0],
    settings = track?.getSettings() || {};
  return {
    label: track?.label || t('名称未提供', 'Unnamed device'),
    deviceId: settings.deviceId || '',
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
  };
}

export async function acquireWithTimeout(acquire, constraints, label, signal) {
  let expired = false,
    timer,
    onAbort;
  if (signal?.aborted) throw new Error(label + '已取消');
  const pending = Promise.resolve().then(() => acquire(constraints));
  pending.then(
    (stream) => {
      if (expired) stream.getTracks().forEach((track) => track.stop());
    },
    () => {},
  );
  try {
    return await Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error(label + '启动超时，请重试'));
        }, 12000);
        onAbort = () => {
          expired = true;
          reject(new Error(label + '已取消'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
