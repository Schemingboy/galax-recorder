import test from 'node:test';
import assert from 'node:assert/strict';
import { SilenceGuard, normalizeSilenceMinutes } from '../extension/silence.js';
import { isRoomUrl, isCapturableUrl, siteLabel, sourceOrigin } from '../extension/sites.js';

// 先听到一次声音，之后的静音才开始计时。
function heard(guard, at = 0) {
  assert.equal(guard.observe([-20], at), false);
  return guard;
}
function samples(guard, start, end, levels = [-90], step = 250) {
  let stopped = false;
  for (let now = start; now <= end; now += step) {
    stopped ||= guard.observe(levels, now);
  }
  return stopped;
}

test('默认关闭、非法值和电平缺失都不能触发自动停止', () => {
  for (const value of [undefined, null, -1, 1, '20', NaN, Infinity]) {
    assert.equal(normalizeSilenceMinutes(value), 0);
    assert.equal(samples(new SilenceGuard(value), 0, 1_800_000), false);
  }
  const guard = heard(new SilenceGuard(20));
  for (const levels of [null, [], [null], [-90, NaN], [-90, undefined], [Infinity]]) {
    guard.observe([-90], 0);
    assert.equal(guard.observe(levels, 1_200_000), false);
    assert.equal(guard.remainingMs, null);
  }
});

test('完整连续无声 20 分钟才触发，不能提前', () => {
  const guard = heard(new SilenceGuard(20));
  assert.equal(samples(guard, 0, 1_199_750), false);
  assert.equal(guard.remainingMs, 250);
  assert.equal(guard.observe([-90], 1_200_000), true);
  assert.equal(guard.remainingMs, 0);
});

test('任意一路恢复声音重新计时，混合抵消也不能误停', () => {
  for (const audible of [
    [-20, -90],
    [-90, -20],
    [-60, -90],
  ]) {
    const guard = heard(new SilenceGuard(20));
    assert.equal(samples(guard, 0, 1_199_750, [-90, -90]), false);
    assert.equal(guard.observe(audible, 1_200_000), false);
    assert.equal(guard.remainingMs, 1_200_000);
    assert.equal(guard.observe([-90, -90], 1_200_250), false);
  }
});

test('后台长时间未采样和时钟倒退不能冒充持续无声', () => {
  for (const jump of [1_800_000, -100]) {
    const guard = heard(new SilenceGuard(20));
    samples(guard, 0, 1_199_750);
    assert.equal(guard.observe([-90], jump), false);
    assert.equal(guard.remainingMs, 1_200_000);
  }
  const guard = heard(new SilenceGuard(20));
  samples(guard, 0, 1_199_750);
  guard.observe(null, 1_200_000);
  assert.equal(guard.observe([-90], 1_200_250), false);
  assert.equal(guard.remainingMs, 1_200_000);
});

test('本场还没听到声音时不计时：会议晚开不会被误停', () => {
  const guard = new SilenceGuard(20);
  assert.equal(samples(guard, 0, 3_600_000), false, '整整一小时静音也不停');
  assert.equal(guard.waitingForSound, true);
  assert.equal(guard.remainingMs, null);
  // 第一次出声之后才开始算，满 20 分钟才停。
  assert.equal(guard.observe([-25], 3_600_250), false);
  assert.equal(guard.waitingForSound, false);
  assert.equal(samples(guard, 3_600_500, 4_800_000), false);
  assert.equal(guard.observe([-90], 4_800_250), true);
  // 测量失败重置计时，但不会忘记已经听到过声音。
  const again = heard(new SilenceGuard(10));
  again.observe(null, 0);
  assert.equal(again.waitingForSound, false);
});

test('档位只到 30 分钟；旧版 60 分钟归到 30，不悄悄关闭', () => {
  const all = [0, 5, 10, 15, 20, 25, 30];
  assert.deepEqual(all.map(normalizeSilenceMinutes), all);
  assert.equal(normalizeSilenceMinutes(60), 30);
  assert.equal(normalizeSilenceMinutes(45), 0);
});

test('持续底噪超过阈值不会被当成安静', () => {
  assert.equal(samples(new SilenceGuard(20), 0, 1_800_000, [-80, -50]), false);
});

test('站点只接受明确的 HTTPS 主机，拒绝伪造域名和特殊协议', () => {
  for (const value of [
    undefined,
    '',
    'not a URL',
    'https://evil.test/',
    'https://galax.lonelyreader.com.evil.test',
    'https://galax.lonelyreader.com@evil.test',
    'http://galax.lonelyreader.com',
    'ftp://galax.lonelyreader.com',
  ]) {
    assert.equal(isRoomUrl(value), false, String(value));
  }
  assert.equal(isRoomUrl('https://galax.lonelyreader.com/room?id=123'), true);
  assert.equal(isRoomUrl('https://astria.lonelyreader.com/room'), true);
});

test('任意普通网页可录；内部页、扩展页、商店页不可录', () => {
  for (const value of [
    'https://www.bilibili.com/video/BV1',
    'http://localhost:8080/',
    'https://meeting.tencent.com/dm/abc',
    'https://galax.lonelyreader.com/room',
    'https://chrome.google.com/search',
    'file:///C:/music/a.html',
  ])
    assert.equal(isCapturableUrl(value), true, value);
  for (const value of [
    undefined,
    '',
    'not a URL',
    'chrome://settings',
    'edge://settings',
    'chrome-extension://abc/popup.html',
    'about:blank',
    'data:text/html,hi',
    'view-source:https://example.com',
    'https://chromewebstore.google.com/detail/x',
    'https://chrome.google.com/webstore/detail/x',
  ])
    assert.equal(isCapturableUrl(value), false, String(value));
});

test('站点名：房间沿用杜康坊，其他网页取网站主体名，不带 .com 等后缀', () => {
  const cases = {
    'https://galax.lonelyreader.com/room': '杜康坊',
    'https://www.bilibili.com/video/1': 'bilibili',
    'https://bilibili.com/': 'bilibili',
    'https://meeting.tencent.com/dm/abc': 'tencent',
    'https://news.sina.com.cn/a': 'sina',
    'https://www.bbc.co.uk/news': 'bbc',
    'https://zoom.us/j/1': 'zoom',
    'http://localhost:3000/': 'localhost',
    'http://192.168.1.5:8080/': '192.168.1.5',
    'file:///C:/a.html': '本地文件',
    nonsense: '录音',
  };
  for (const [url, label] of Object.entries(cases)) assert.equal(siteLabel(url), label, url);
  for (const url of Object.keys(cases)) assert.doesNotMatch(siteLabel(url), /\.(com|cn|uk|us)$/);
  assert.equal(sourceOrigin('https://www.bilibili.com/a?b'), 'https://www.bilibili.com');
  assert.notEqual(sourceOrigin('https://example.com/'), sourceOrigin('https://www.bilibili.com/'));
});
