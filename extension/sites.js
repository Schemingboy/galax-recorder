// 产品范围统一在这里维护；不将任意网页默认视为可录制房间。
export const ROOM_HOSTS = Object.freeze(['astria.lonelyreader.com', 'galax.lonelyreader.com']);

export function isRoomUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ROOM_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}
