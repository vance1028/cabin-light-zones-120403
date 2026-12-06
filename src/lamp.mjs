// 阅读灯（direct 设备）：即时响应，输出比 0..1，可带可用时间窗（sourceWindows）。
// 灯本身不建模过渡；补光对邻座屏幕的反射全部走标定 influence 表达。
export class ReadingLamp {
  constructor({ id, output = 0, windows = [] }) {
    this.id = id
    this.output = output
    this.target = output
    this.windows = windows.map(w => ({ ...w }))
  }

  availableAt(t) {
    if (this.windows.length === 0) return true
    return this.windows.some(w => t >= w.from && t <= w.to)
  }

  // 返回是否实际兑现；不可用时段的命令不改变输出。
  setOutput(value, t) {
    const v = clamp01(value)
    if (!this.availableAt(t)) return { applied: false, output: this.output }
    this.output = v
    this.target = v
    return { applied: true, output: this.output }
  }

  snapshot(t) {
    return {
      id: this.id,
      output: round(this.output),
      available: this.availableAt(t),
      windows: this.windows,
    }
  }
}

// 灯具驱动：把多只阅读灯作为一个 direct 设备回报实际输出比（protocol.md）。
export class LampDriver {
  constructor({ id, lamps, bootId = 'lamp-1' }) {
    this.id = id
    this.mode = 'direct'
    this.lamps = lamps
    this.bootId = bootId
    this.seq = 0
    this.online = true
    this.frames = []
  }

  command(targets, at) {
    const actual = {}
    for (const lamp of this.lamps) {
      if (targets[lamp.id] === undefined) continue
      actual[lamp.id] = lamp.setOutput(targets[lamp.id], at)
    }
    const frame = {
      device: this.id,
      boot: this.bootId,
      seq: ++this.seq,
      at,
      stage: 'direct',
      actual,
    }
    this.frames.push(frame)
    return frame
  }

  report(at) {
    const frame = {
      device: this.id,
      boot: this.bootId,
      seq: ++this.seq,
      at,
      stage: 'direct',
      actual: Object.fromEntries(this.lamps.map(l => [l.id, round(l.output)])),
    }
    this.frames.push(frame)
    return frame
  }

  snapshot(t) {
    return {
      id: this.id,
      mode: 'direct',
      online: this.online,
      lamps: this.lamps.map(l => l.snapshot(t)),
    }
  }
}

const clamp01 = v => Math.min(1, Math.max(0, v))
const round = v => Math.round(v * 1000) / 1000
