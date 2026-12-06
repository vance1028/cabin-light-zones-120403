// 光照场：合成标定表给出每个光源在 100% 状态下对各测点的 lux 贡献。
// 同时维护两类解释：
//   1) 真实照度（台架全知视角，仅供核对，不发给调度器当证据）；
//   2) 证据照度（实测样本 ± errLux，或按光源可达包络 + 标定关系误差推得的区间）。
// 窗片来源另乘 exteriorMultiplier（protocol.md），灯具来源按实际输出比折算。

export class LightField {
  constructor({ calibration, panes, lamps, daylight, gainRelErr = 0.05 }) {
    this.calibration = calibration.map(c => ({ ...c, influence: { ...c.influence } }))
    this.panes = new Map(panes.map(p => [p.id, p]))
    this.lamps = new Map(lamps.map(l => [l.id, l]))
    this.daylight = daylight
    this.gainRelErr = gainRelErr // 标定表自身的相对误差界
  }

  static get KIND() {
    return { WINDOW: 'window', LAMP: 'lamp' }
  }

  sourceKind(sourceId) {
    if (this.panes.has(sourceId)) return 'window'
    if (this.lamps.has(sourceId)) return 'lamp'
    return 'unknown'
  }

  influence(sensorId, sourceId) {
    return this.calibration.find(c => c.id === sensorId)?.influence[sourceId] ?? 0
  }

  // 单光源在 t 时刻对测点的真实贡献。
  trueContribution(sensorId, sourceId, t) {
    const g = this.influence(sensorId, sourceId)
    const pane = this.panes.get(sourceId)
    if (pane) return g * this.daylight.exteriorAt(t, pane) * pane.transmission
    const lamp = this.lamps.get(sourceId)
    if (lamp) return g * lamp.output
    return 0
  }

  // 真实照度：全知值，带每个光源的明细。
  trueLux(sensorId, t) {
    const perSource = []
    let total = 0
    for (const sourceId of Object.keys(this.calRow(sensorId).influence)) {
      const lux = this.trueContribution(sensorId, sourceId, t)
      total += lux
      perSource.push({ source: sourceId, kind: this.sourceKind(sourceId), lux: round(lux) })
    }
    return { lux: round(total), perSource }
  }

  calRow(sensorId) {
    const row = this.calibration.find(c => c.id === sensorId)
    if (!row) throw new Error(`未知测点 ${sensorId}`)
    return row
  }

  // 按当前设备状态与外部光推得的单光源贡献包络。
  // 窗片在过渡中时使用其物理可达包络；遮挡并不会减弱外部光（只影响测点证据）。
  contributionEnvelope(sensorId, sourceId, t) {
    const g0 = this.influence(sensorId, sourceId)
    const pane = this.panes.get(sourceId)
    if (pane) {
      const ext = this.daylight.exteriorAt(t, pane)
      const [tLo, tHi] = pane.envelope()
      return scale(g0 * ext * tLo, g0 * ext * tHi, this.gainRelErr)
    }
    const lamp = this.lamps.get(sourceId)
    if (lamp) return scale(g0 * lamp.output, g0 * lamp.output, this.gainRelErr)
    return { lo: 0, hi: 0 }
  }

  // 模型包络：所有光源贡献区间求和，再加该测点声明的 errLux。
  modelEnvelope(sensorId, t) {
    const row = this.calRow(sensorId)
    const perSource = []
    let lo = 0
    let hi = 0
    for (const sourceId of Object.keys(row.influence)) {
      const e = this.contributionEnvelope(sensorId, sourceId, t)
      lo += e.lo
      hi += e.hi
      perSource.push({ source: sourceId, kind: this.sourceKind(sourceId), lo: round(e.lo), hi: round(e.hi) })
    }
    return { lo: round(lo - row.errLux), hi: round(hi + row.errLux), perSource, basis: 'model' }
  }

  // 实测证据：取最近一次未遮挡样本，区间为读数 ± errLux。
  // 返回 null 表示当前没有任何可证明该测点的实测。
  observedInterval(sensor, minAt) {
    const sample = sensor.latestOpenSample(minAt)
    if (!sample) return null
    return {
      lo: round(sample.lux - sensor.errLux),
      hi: round(sample.lux + sensor.errLux),
      at: sample.at,
      basis: 'sample',
      sample,
    }
  }

  // 单测点当前可证明区间。
  // 遮挡：不能证明任何范围；光束扫过：旧样本条件已变，只能等待新实测；
  // 其余情况把实测区间与当前模型包络取交集。
  provenAt(sensor, t, minAt = -Infinity) {
    const model = this.modelEnvelope(sensor.id, t)
    const observed = this.observedInterval(sensor, minAt)
    if (sensor.isCoveredAt(t)) {
      return { ...model, observed: null, covered: true, provable: false, reason: 'observer-covered' }
    }
    if (!observed) return { ...model, observed: null, covered: false, provable: false, reason: 'sample-pending' }
    // 外部光束在采样后扫过影响该测点的任一窗片：旧实测不能解释当前照度。
    const stalePanes = [...this.panes.values()].filter(
      p => (this.influence(sensor.id, p.id) ?? 0) > 0 &&
        this.daylight.sweepHitsBetween(p, observed.at + 1, t)
    )
    if (stalePanes.length) {
      return { ...model, observed, covered: false, provable: false, reason: 'daylight-moved', staleSince: observed.at }
    }
    const lo = Math.max(model.lo, observed.lo)
    const hi = Math.min(model.hi, observed.hi)
    if (lo > hi) {
      return { ...model, observed, covered: false, provable: false, reason: 'inconsistent-evidence' }
    }
    return {
      lo: round(lo),
      hi: round(hi),
      consistent: true,
      observed,
      covered: false,
      provable: true,
      perSource: model.perSource,
      basis: 'intersection',
      reason: 'ok',
    }
  }

  // 座位证据：不同观测点是不同物理量（书页/屏幕/窗向），不能跨测点取交集，
  // 按测点各自给区间；整体可证明要求每个未遮挡测点都有一致证据。
  seatEvidence(observers, t, minAt = -Infinity) {
    const rows = observers.map(s => this.provenAt(s, t, minAt))
    const open = rows.filter(r => !r.covered)
    if (open.length === 0) {
      return { provable: false, lo: null, hi: null, reason: 'all-observers-covered', rows }
    }
    const failed = open.find(r => !r.provable)
    if (failed) {
      return { provable: false, lo: null, hi: null, reason: failed.reason, rows }
    }
    // 兼容单测点座位：直接给出该测点区间；多测点时区间留在 rows 中。
    const single = open.length === 1 ? open[0] : null
    return {
      provable: true,
      lo: single ? single.lo : null,
      hi: single ? single.hi : null,
      reason: 'ok',
      rows,
    }
  }
}

function scale(lo, hi, rel) {
  const span = Math.max(Math.abs(lo), Math.abs(hi)) * rel
  return { lo: Math.max(0, lo - span), hi: hi + span }
}

const round = v => Math.round(v * 100) / 100
