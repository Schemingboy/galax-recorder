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
  if (session.exportState === 'interrupted') return session.exportedAt ? '文件已移走' : '保存失败';
  if (session.state === 'failed' && !session.bytes) return '无音频';
  if (session.state === 'interrupted' || session.state === 'failed')
    return session.exportState === 'complete' ? '中断 · 已保存' : '中断 · 待保存';
  if (session.exportState === 'complete') return '已保存';
  return session.state === 'legacy' ? '旧版备份' : '待保存';
}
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
    }[message] || message
  );
}
