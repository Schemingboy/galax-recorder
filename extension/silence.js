export const SILENCE_OPTIONS = Object.freeze([0, 10, 20, 30, 60]);
export const SILENCE_THRESHOLD_DB = -60;
const MAX_SAMPLE_GAP_MS = 2000;

export function normalizeSilenceMinutes(value) {
  return SILENCE_OPTIONS.includes(value) ? value : 0;
}

// 只累计连续、有效的电平观察。计时跳跃或测量失败都重新计时，避免误停。
export class SilenceGuard {
  constructor(minutes) {
    this.minutes = normalizeSilenceMinutes(minutes);
    this.limitMs = this.minutes * 60_000;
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
    this.monitoring = true;
    // 任一路有声都重新计时，不能用混合后相互抵消的电平判断。
    if (levels.some((level) => level >= SILENCE_THRESHOLD_DB)) {
      this.quietMs = 0;
      this.lastSampleAt = now;
      return false;
    }
    if (this.lastSampleAt !== null) this.quietMs += gap;
    this.lastSampleAt = now;
    return this.quietMs >= this.limitMs;
  }

  get remainingMs() {
    return this.limitMs && this.monitoring ? Math.max(0, this.limitMs - this.quietMs) : null;
  }
}
