export const $ = (id) => document.getElementById(id);
export async function request(type, values = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'background', type, ...values });
  if (!response?.ok) throw new Error(response?.error || '后台暂未响应，录音状态未确认');
  return response.data;
}
export const size = (value) =>
  value
    ? value < 1048576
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
    return session.state === 'stopping' ? '收尾中' : '录制中';
  if (session.exportState === 'preparing') return '整理中';
  if (session.exportState === 'downloading') return '保存中';
  if (session.exportState === 'interrupted') return '待重试';
  if (session.state === 'failed' && !session.bytes) return '无音频';
  if (session.state === 'interrupted' || session.state === 'failed')
    return session.exportState === 'complete' ? '部分已保存' : '部分可恢复';
  if (session.exportState === 'complete') return '已保存';
  return session.state === 'legacy' ? '旧版暂存' : '待导出';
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
      USER_CANCELED: '下载已取消，暂存已保留',
      FILE_NO_SPACE: '下载磁盘空间不足，暂存已保留',
      FILE_ACCESS_DENIED: '无法写入下载目录，暂存已保留',
      FILE_FAILED: '下载写入失败，暂存已保留',
      NETWORK_FAILED: '下载中断，暂存已保留',
    }[message] || message
  );
}
