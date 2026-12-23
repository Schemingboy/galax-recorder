import test from 'node:test';
import assert from 'node:assert/strict';
import { LightTrace, LIGHT_POINTS, reach, shape, sky, unpackLight } from '../extension/light.js';
const record = (seconds, level) => {
  const trace = new LightTrace();
  for (let ms = 0; ms <= seconds * 1000; ms += 250) trace.observe(level(ms / 1000), ms);
  return trace;
};

test('每 4 秒记一格，五小时约 4500 个数', () => {
  const trace = record(5 * 3600, () => -30);
  assert.equal(trace.levels.length, 4500);
  assert.ok(trace.levels.every((value) => value === trace.levels[0]));
});

test('电平未知或中途停顿时补空格，后面的光不错位', () => {
  const trace = record(40, (s) => (s >= 8 && s < 20 ? null : -20));
  assert.equal(trace.levels.length, 10);
  assert.deepEqual(
    trace.levels.map((value) => value > 0),
    [true, true, false, false, false, true, true, true, true, true],
  );
  const slept = new LightTrace();
  slept.observe(-20, 0);
  slept.observe(-20, 41000);
  assert.equal(slept.levels.length, 10);
});

test('面板只取新增部分；位置不对就从头给', () => {
  const trace = record(40, () => -20);
  assert.equal(trace.since(7).levels.length, 3);
  assert.deepEqual(
    [trace.since(99).from, trace.since(-1).from, trace.since(undefined).from],
    [0, 0, 0],
  );
});

test('响处宽、静处窄；全程静音不放大底噪', () => {
  const levels = record(400, (s) => (s < 200 ? -20 : -55)).levels;
  const light = shape(levels);
  assert.equal(light.length, LIGHT_POINTS);
  assert.ok(light[60] > 200 && light[300] < 60, `${light[60]} ${light[300]}`);
  assert.ok(Math.max(...shape(record(400, () => -90).levels)) === 0);
  assert.ok(shape([], -20).some((value) => value > 0));
  assert.ok(shape([]).every((value) => value === 0));
});

test('光一直往岸边走，不倒退也不越界', () => {
  let before = 0;
  for (let minute = 0; minute <= 1440; minute++) {
    const now = reach(minute * 60000);
    assert.ok(now >= before && now <= 1);
    before = now;
  }
  assert.ok(reach(60_000) > 0.15 && reach(3_600_000) < 0.85 && reach(18_000_000) > 0.93);
  for (let hour = 0; hour < 24; hour++) assert.equal(sky(hour).length, 4);
});

test('随录音存下来的月光大小固定，读回来和当时画的一样；不满 4 秒也有', () => {
  const trace = record(5 * 3600, (s) => (s % 600 < 300 ? -20 : -55));
  const saved = trace.pack();
  assert.equal(saved.length, 480);
  assert.deepEqual(unpackLight(saved), shape(trace.levels, -20));
  assert.equal(unpackLight(new LightTrace().pack()).length, LIGHT_POINTS);
  assert.ok(unpackLight(record(2, () => -20).pack()).some((value) => value > 0));
});
