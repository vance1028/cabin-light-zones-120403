// 固定观测点（照度传感器）。
// errLux 是该传感器所属安装期声明的合成误差界；被遮挡后仍可存在，但
// 其样本不能证明任何范围（台架记录测得事实，解释层另行排除）。
export class Sensor {
  constructor({ id, errLux, era = null, kind = 'observer', covered = false }) {
    this.id = id
    this.errLux = errLux
    this.era = era
    this.kind = kind
    this.covered = covered
    this.coverLog = covered ? [{ at: 0, covered: true }] : []
    this.samples = [] // {at, lux, covered, exterior}
  }

  setCovered(at, covered) {
    if (this.covered === covered) return
    this.covered = covered
    this.coverLog.push({ at, covered })
  }

  // 采一次样：真实照度 + 该传感器声明界内的确定性噪声；遮挡样本照样记录。
  sample(at, trueLux, rng, exterior = null) {
    const lux = Math.max(0, Math.round(trueLux + rng.noise(this.errLux)))
    const record = { id: this.id, at, lux, covered: this.covered, exterior }
    this.samples.push(record)
    return record
  }

  // 返回覆盖该测点的遮挡区间，供解释层判断某时刻证据是否可用。
  coveredIntervals(horizon = Infinity) {
    const out = []
    let start = null
    for (const e of this.coverLog) {
      if (e.covered) start = e.at
      else if (start !== null) {
        out.push([start, Math.min(e.at, horizon)])
        start = null
      }
    }
    if (start !== null) out.push([start, horizon])
    return out
  }

  isCoveredAt(t) {
    let covered = false
    for (const e of this.coverLog) {
      if (e.at <= t) covered = e.covered
      else break
    }
    return covered
  }

  // 最近一次未被遮挡且不早于 minAt 的样本。
  latestOpenSample(minAt = -Infinity) {
    for (let i = this.samples.length - 1; i >= 0; i--) {
      const s = this.samples[i]
      if (!s.covered && s.at >= minAt) return s
    }
    return null
  }

  snapshot() {
    return {
      id: this.id,
      errLux: this.errLux,
      era: this.era,
      kind: this.kind,
      covered: this.covered,
      sampleCount: this.samples.length,
      latest: this.samples.at(-1) ?? null,
    }
  }
}
