// 产品范围统一在这里维护。v2.5 起任意普通网页都可录制；杜康坊房间保留专属命名。
export const ROOM_HOSTS = Object.freeze(['astria.lonelyreader.com', 'galax.lonelyreader.com']);
// 浏览器不允许扩展采集应用商店页面；内部页由协议排除。
const STORE_HOSTS = Object.freeze(['chromewebstore.google.com', 'chrome.google.com']);

const parse = (value) => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

export function isRoomUrl(value) {
  const url = parse(value);
  return url?.protocol === 'https:' && ROOM_HOSTS.includes(url.hostname);
}

// 普通网页（http/https/本地文件）可录；浏览器内部页、扩展页、商店页不可录。
export function isCapturableUrl(value) {
  const url = parse(value);
  if (!url) return false;
  if (url.protocol === 'file:') return true;
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return false;
  return !(
    STORE_HOSTS.includes(url.hostname) &&
    (url.hostname !== 'chrome.google.com' || url.pathname.startsWith('/webstore'))
  );
}

// 同源才视为同一来源；用于停止后是否恢复原静音。
export function sourceOrigin(value) {
  const url = parse(value);
  if (!url) return '';
  return url.protocol === 'file:' ? 'file:' : url.origin;
}

// 「com.cn」「co.uk」这类两段后缀的第二段。
const SECOND_LEVEL = new Set(['com', 'net', 'org', 'gov', 'edu', 'co', 'ac']);
// 文件名前缀：杜康坊房间沿用「杜康坊」，其他网页取网站主体名，不带 .com 等后缀：
// www.bilibili.com → bilibili，meeting.tencent.com → tencent，sina.com.cn → sina。
export function siteLabel(value) {
  const url = parse(value);
  if (!url) return '录音';
  if (isRoomUrl(value)) return '杜康坊';
  if (url.protocol === 'file:') return '本地文件';
  const host = url.hostname.toLowerCase();
  // IP 地址与单段主机名（localhost）原样使用。
  if (/^[\d.]+$/.test(host) || host.startsWith('['))
    return host.replace(/[^0-9a-f.]/g, '') || '录音';
  const parts = host.split('.').filter(Boolean);
  let main = parts[0];
  if (parts.length >= 3 && parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2)))
    main = parts.at(-3);
  else if (parts.length >= 2) main = parts.at(-2);
  return main.replace(/[^a-z0-9-]/g, '').slice(0, 40) || '录音';
}
