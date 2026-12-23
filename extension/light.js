// 月光的数据：录音进程每 4 秒记一个响度，面板再把它排成从海平线到岸边的一条光。
// 与浏览器无关，可单独测试。只记响度，不含任何声音内容。
export const LIGHT_STEP_MS = 4000;
export const LIGHT_POINTS = 360;
const toByte = (db) => Math.round((Math.max(-100, Math.min(0, db)) + 100) * 2.55);

export class LightTrace {
  constructor() {
    this.levels = [];
    this.startedAt = null;
    this.power = 0;
    this.samples = 0;
  }
  // now 用单调时钟。电平未知也要推进时间，否则后面的光会整体错位。
  observe(db, now) {
    this.startedAt ??= now;
    const slot = Math.floor((now - this.startedAt) / LIGHT_STEP_MS);
    if (slot > this.levels.length) {
      this.levels.push(this.samples ? toByte(10 * Math.log10(this.power / this.samples)) : 0);
      while (this.levels.length < slot) this.levels.push(0);
      this.power = this.samples = 0;
    }
    if (!Number.isFinite(db)) return;
    this.power += 10 ** (db / 10);
    this.samples++;
  }
  // 随录音存进账本的一份：固定 480 个字符，不随时长变大。含还没满 4 秒的最后一格。
  pack() {
    const rest = this.samples ? 10 * Math.log10(this.power / this.samples) : null;
    return btoa(String.fromCharCode(...shape(this.levels, rest)));
  }
  since(from) {
    const start = Number.isInteger(from) && from >= 0 && from <= this.levels.length ? from : 0;
    return { from: start, levels: this.levels.slice(start) };
  }
}

export const unpackLight = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// 光已经铺到离岸多近（0～1）。总时长事先不知道：开头走得快，越近岸越慢，五小时左右到岸边。
export const reach = (ms) =>
  ms > 0 ? 0.1 + 0.9 * (1 - Math.exp(-((ms / 2_400_000) ** 0.6))) : 0.1;

// 按本场的安静与响亮拉开对比；至少留 24 dB 的跨度，免得把底噪放大成满屏的光。
export function shape(levels, liveDb) {
  const all = Number.isFinite(liveDb) ? [...levels, toByte(liveDb)] : levels;
  const out = new Uint8Array(LIGHT_POINTS);
  if (!all.length) return out;
  const sorted = Float32Array.from(all).sort();
  const at = (q) => sorted[Math.round((sorted.length - 1) * q)] / 2.55 - 100;
  const high = Math.max(-45, at(0.96));
  const low = Math.min(high - 24, Math.max(-62, at(0.04)));
  for (let i = 0; i < LIGHT_POINTS; i++) {
    const a = (i / LIGHT_POINTS) * all.length,
      b = ((i + 1) / LIGHT_POINTS) * all.length;
    let value = 0;
    if (b - a >= 1) {
      const from = Math.floor(a),
        to = Math.max(from + 1, Math.floor(b));
      for (let j = from; j < to; j++) value += all[j];
      value /= to - from;
    } else {
      const x = Math.max(0, Math.min(all.length - 1, (a + b) / 2 - 0.5)),
        j = Math.floor(x);
      value = all[j] + ((all[j + 1] ?? all[j]) - all[j]) * (x - j);
    }
    const v = (value / 2.55 - 100 - low) / (high - low);
    out[i] = Math.round(Math.max(0, Math.min(1, v)) * 255);
  }
  return out;
}

// 天顶、海平线、深水、月亮。按开录的钟点选。
const SKIES = {
  dawn: ['2a2b4d', 'b9a3b4', '191c38', 'fff2e2'],
  day: ['34506e', 'f0bfa2', '1c3450', 'fff1da'],
  dusk: ['3b3a5c', 'e8a48c', '232744', 'ffe3bd'],
  night: ['14233f', '8fa3b0', '0c1a30', 'fff0cf'],
  late: ['0b1c24', '4f7579', '071318', 'f3f7ee'],
};
export function sky(hour) {
  if (hour < 5) return SKIES.late;
  if (hour < 8) return SKIES.dawn;
  if (hour < 17) return SKIES.day;
  return hour < 21 ? SKIES.dusk : SKIES.night;
}
