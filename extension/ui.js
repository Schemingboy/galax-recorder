export const $ = (id) => document.getElementById(id);
export async function request(type, values = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'background', type, ...values });
  if (!response?.ok) throw new Error(response?.error || '后台暂未响应，录音状态未确认');
  return response.data;
}
export const size = (value) =>
  value
    ? value < 1024
      ? '<1 KB'
      : value < 1048576
        ? (value / 1024).toFixed(0) + ' KB'
        : (value / 1048576).toFixed(1) + ' MB'
    : '—';
export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}
export function statusLabel(session) {
  if (['starting', 'recording', 'stopping'].includes(session.state))
    return session.state === 'stopping' ? '保存中' : '录制中';
  if (session.exportState === 'preparing') return '保存中';
  if (session.exportState === 'downloading') return '保存中';
  if (session.exportState === 'interrupted') return session.exportedAt ? '文件已不在' : '保存失败';
  if (session.state === 'failed' && !session.bytes) return '无音频';
  if (session.state === 'interrupted' || session.state === 'failed')
    return session.exportState === 'complete' ? '中断 · 已保存' : '中断 · 待保存';
  if (session.exportState === 'complete') return '已保存';
  return session.state === 'legacy' ? '旧版备份' : '待保存';
}
// 存好过，后来文件不在原处了：多半是用户自己删掉或搬走的，不算出错。
export const fileGone = (session) =>
  !!session.exportedAt && (session.exportState === 'interrupted' || !!session.keepNote);
export const localDate = (value) =>
  new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(value);
export function friendlyIssue(message) {
  return (
    {
      USER_CANCELED: '保存已取消，备份还在',
      FILE_NO_SPACE: '下载文件夹所在磁盘空间不足，备份还在',
      FILE_ACCESS_DENIED: '无法写入下载文件夹，备份还在',
      FILE_FAILED: '录音文件写入失败，备份还在',
      NETWORK_FAILED: '保存中断，备份还在',
      '录音进程中断；已提交的部分仍可导出': '录音中断了，已录的部分还能保存',
    }[message] || message
  );
}

// 正式录制和麦克风试录共用声柱。只平滑图形，原始 dB 与无声停止判断保持独立。
export function createChannel(id, count = 17) {
  const meter = $(id),
    strip = document.createElement('div');
  strip.className = 'bars';
  strip.dataset.meter = id;
  strip.setAttribute('aria-hidden', 'true');
  const bars = Array.from({ length: count }, () => document.createElement('i'));
  strip.append(...bars);
  meter.after(strip);
  const history = new Float32Array(count);
  return (value) => {
    const valid = Number.isFinite(value);
    const db = valid ? Math.max(-100, Math.min(0, value)) : -100;
    meter.value = db;
    meter.setAttribute('aria-valuetext', valid ? db.toFixed(1) + ' dB' : '电平未确认');
    strip.dataset.valid = String(valid);
    if (valid) {
      // 刚开始就铺满整排，不从右边一根根长出来。
      if (!history[count - 1]) history.fill(0.045);
      const level = Math.max(0.045, (db + 100) / 100);
      history.copyWithin(0, 1);
      history[count - 1] = level;
    } else history.fill(0);
    for (let i = 0; i < count; i++) {
      // 中间各格只轻混相邻读数。最右端始终追踪最新读数。
      const height =
        i === count - 1
          ? history[i]
          : (history[i - 1] ?? history[i]) * 0.2 + history[i] * 0.6 + history[i + 1] * 0.2;
      bars[i].style.transform = `scaleY(${height})`;
    }
  };
}
