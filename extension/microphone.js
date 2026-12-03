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
    NotAllowedError: '麦克风未获授权，请打开麦克风设置允许访问',
    NotFoundError: '未找到麦克风，请连接设备后重试',
    NotReadableError: '麦克风无法打开，请检查设备是否被独占',
    OverconstrainedError: '所选麦克风不可用，请在麦克风设置中重新选择',
  };
  return new Error(messages[error?.name] || '麦克风启动失败：' + (error?.message || String(error)));
}

export function microphoneInfo(stream) {
  const track = stream.getAudioTracks()[0],
    settings = track?.getSettings() || {};
  return {
    label: track?.label || '名称未提供',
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
