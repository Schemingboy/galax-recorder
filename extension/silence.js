// 档位不超过 30 分钟：会间休息常见 10–15 分钟，更长的等待只会多录静音。
export const SILENCE_OPTIONS = Object.freeze([0, 5, 10, 15, 20, 25, 30]);
export const SILENCE_THRESHOLD_DB = -60;
const MAX_SAMPLE_GAP_MS = 2000;
// 旧版的 60 分钟归到最长档，不悄悄关闭用户开过的功能。
const LEGACY = new Map([[60, 30]]);

export function normalizeSilenceMinutes(value) {
  if (SILENCE_OPTIONS.includes(value)) return value;
  return LEGACY.get(value) ?? 0;
}

// 只累计连续、有效的电平观察。计时跳跃或测量失败都重新计时，避免误停。
// 本场还没听到过声音时不计时：提前开录或定时开始后会议晚开，都不会被误停。
export class SilenceGuard {
  constructor(minutes) {
    this.minutes = normalizeSilenceMinutes(minutes);
    this.limitMs = this.minutes * 60_000;
    this.heard = false;
    this.reset();
  }

  reset() {
    this.lastSampleAt = null;
    this.quietMs = 0;
    this.monitoring = false;
  }

  observe(levels, now) {
    if (
      !this.limitMs ||
      !Number.isFinite(now) ||
      !levels?.length ||
      !levels.every((level) => Number.isFinite(level))
    ) {
      this.reset();
      return false;
    }
    const gap = this.lastSampleAt === null ? 0 : now - this.lastSampleAt;
    if (gap < 0 || gap > MAX_SAMPLE_GAP_MS) this.reset();
    // 任一路有声都重新计时，不能用混合后相互抵消的电平判断。
    if (levels.some((level) => level >= SILENCE_THRESHOLD_DB)) {
      this.heard = true;
      this.monitoring = true;
      this.quietMs = 0;
      this.lastSampleAt = now;
      return false;
    }
    if (!this.heard) {
      this.lastSampleAt = now;
      return false;
    }
    this.monitoring = true;
    if (this.lastSampleAt !== null) this.quietMs += gap;
    this.lastSampleAt = now;
    return this.quietMs >= this.limitMs;
  }

  // 已开启、电平有效，但本场还没出现过声音。
  get waitingForSound() {
    return !!this.limitMs && !this.heard;
  }

  get remainingMs() {
    return this.limitMs && this.monitoring ? Math.max(0, this.limitMs - this.quietMs) : null;
  }
}
