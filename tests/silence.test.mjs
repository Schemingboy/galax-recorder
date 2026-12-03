import test from 'node:test';
import assert from 'node:assert/strict';
import { SilenceGuard, normalizeSilenceMinutes } from '../extension/silence.js';
import { isRoomUrl } from '../extension/sites.js';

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
  const guard = new SilenceGuard(20);
  for (const levels of [null, [], [null], [-90, NaN], [-90, undefined], [Infinity]]) {
    guard.observe([-90], 0);
    assert.equal(guard.observe(levels, 1_200_000), false);
    assert.equal(guard.remainingMs, null);
  }
});

test('完整连续无声 20 分钟才触发，不能提前', () => {
  const guard = new SilenceGuard(20);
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
    const guard = new SilenceGuard(20);
    assert.equal(samples(guard, 0, 1_199_750, [-90, -90]), false);
    assert.equal(guard.observe(audible, 1_200_000), false);
    assert.equal(guard.remainingMs, 1_200_000);
    assert.equal(guard.observe([-90, -90], 1_200_250), false);
  }
});

test('后台长时间未采样和时钟倒退不能冒充持续无声', () => {
  for (const jump of [1_800_000, -100]) {
    const guard = new SilenceGuard(20);
    samples(guard, 0, 1_199_750);
    assert.equal(guard.observe([-90], jump), false);
    assert.equal(guard.remainingMs, 1_200_000);
  }
  const guard = new SilenceGuard(20);
  samples(guard, 0, 1_199_750);
  guard.observe(null, 1_200_000);
  assert.equal(guard.observe([-90], 1_200_250), false);
  assert.equal(guard.remainingMs, 1_200_000);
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
