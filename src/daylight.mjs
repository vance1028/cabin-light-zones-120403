// 外部日光：基线 multiplier 时间线 + 扫过客舱一段方位角的光束。
// 与 protocol.md 的 exteriorMultiplier 约定一致：窗片贡献另乘该系数。
export class Daylight {
  constructor({ timeline = [], beam = null } = {}) {
    this.timeline = [...timeline].sort((a, b) => a.at - b.at)
    this.beam = beam
  }

  // 阶跃基线：取最后一个 at <= t 的 multiplier。
  baseAt(t) {
    let value = this.timeline.length ? this.timeline[0].multiplier : 1
    for (const point of this.timeline) {
      if (point.at <= t) value = point.multiplier
      else break
    }
    return value
  }

  // 光束中心随时间在方位角上移动；对给定窗片方位角返回附加 multiplier。
  beamAddAt(t, azimuth) {
    const b = this.beam
    if (!b || t < b.start || t > b.end) return 0
    const progress = (t - b.start) / (b.end - b.start)
    const center = b.fromAzimuth + (b.toAzimuth - b.fromAzimuth) * progress
    const d = (azimuth - center) / b.width
    return b.peak * Math.exp(-(d * d))
  }

  // 某片窗在 t 时刻看到的外部光系数。
  exteriorAt(t, pane) {
    return this.baseAt(t) + this.beamAddAt(t, pane.azimuth ?? 0)
  }

  sweepState(t) {
    const b = this.beam
    if (!b || t < b.start || t > b.end) return { active: false, center: null }
    const progress = (t - b.start) / (b.end - b.start)
    return {
      active: true,
      center: b.fromAzimuth + (b.toAzimuth - b.fromAzimuth) * progress,
    }
  }

  // 光束是否在 [from,to] 内影响过某方位角窗片（用于判定旧证据是否失效）。
  sweepHitsBetween(pane, from, to) {
    const b = this.beam
    if (!b) return false
    const start = Math.max(from, b.start)
    const end = Math.min(to, b.end)
    if (start > end) return false
    for (let t = start; t <= end; t += 1) {
      if (this.beamAddAt(t, pane.azimuth ?? 0) > b.peak * 0.05) return true
    }
    return false
  }
}
