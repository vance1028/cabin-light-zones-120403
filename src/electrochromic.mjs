// 电致变色窗片与两类驱动。
// 关键事实：驱动回报的目标档位（received/stable）与窗片物理透光比是两个事实，
// 变深 clearToDark 与变浅 darkToClear 耗时不同，过渡按透光比线性推进。

export class Pane {
  constructor({ id, levels, clearToDark, darkToClear, azimuth = 0, initialIndex = null }) {
    this.id = id
    this.levels = [...levels]
    this.clearToDark = clearToDark
    this.darkToClear = darkToClear
    this.azimuth = azimuth
    const start = initialIndex ?? this.levels.length - 1 // 默认最透明
    this.levelIndex = start
    this.targetIndex = start
    this.transmission = this.levels[start]
    this.transition = null // {fromT,toT,fromIndex,toIndex,remaining,duration,direction}
  }

  // 下发目标档；已在该档或正在过渡到该档时返回 false（不产生新帧）。
  command(index) {
    if (index === this.targetIndex) return false
    const fromT = this.transmission
    const toT = this.levels[index]
    const duration = toT < fromT ? this.clearToDark : this.darkToClear
    this.targetIndex = index
    this.transition = {
      fromT,
      toT,
      fromIndex: this.levelIndex,
      toIndex: index,
      remaining: duration,
      duration,
      direction: toT < fromT ? 'darkening' : 'clearing',
    }
    return true
  }

  // 物理推进 dt 秒，不依赖驱动是否在线——断电命令仍会走完。
  update(dt) {
    const tr = this.transition
    if (!tr) return
    tr.remaining -= dt
    if (tr.remaining <= 0) {
      this.transmission = tr.toT
      this.levelIndex = tr.toIndex
      this.transition = null
    } else {
      const p = 1 - tr.remaining / tr.duration
      this.transmission = tr.fromT + (tr.toT - tr.fromT) * p
    }
  }

  get inTransition() {
    return this.transition !== null
  }

  get stable() {
    return this.transition === null
  }

  // 当前物理透光比的可达包络（用于在没有新实测时保留不能证明的范围）。
  envelope() {
    if (!this.transition) return [this.transmission, this.transmission]
    const lo = Math.min(this.transmission, this.transition.toT)
    const hi = Math.max(this.transmission, this.transition.toT)
    return [lo, hi]
  }

  snapshot() {
    return {
      id: this.id,
      levelIndex: this.levelIndex,
      targetIndex: this.targetIndex,
      transmission: round(this.transmission),
      inTransition: this.inTransition,
      direction: this.transition?.direction ?? null,
      remaining: this.transition ? Math.max(0, this.transition.remaining) : 0,
      envelope: this.envelope().map(round),
      levels: this.levels,
      azimuth: this.azimuth,
    }
  }
}

// 驱动基类：帧序号按 boot 单独计数，断连期间窗片继续物理变化。
export class WindowDriver {
  constructor({ id, mode, panes, bootId }) {
    this.id = id
    this.mode = mode
    this.panes = panes
    this.bootId = bootId
    this.seq = 0
    this.online = true
    this.frames = []
    this.disconnectedAt = null
  }

  nextFrame(partial) {
    const frame = {
      device: this.id,
      boot: this.bootId,
      seq: ++this.seq,
      at: partial.at,
      stage: partial.stage,
      ...partial,
    }
    delete frame.at0
    this.frames.push(frame)
    return frame
  }

  // 下发档位；离线时拒绝并留下一条 unreachable 帧，物理状态不受影响。
  command(targets, at) {
    if (!this.online) {
      return this.nextFrame({ at, stage: 'unreachable', targets })
    }
    const accepted = this.dispatch(targets)
    return this.nextFrame({ at, stage: 'received', targets, accepted })
  }

  dispatch() {
    throw new Error('not implemented')
  }

  // 过渡中每拍回报实际透光比；稳定回报 stable 档。
  report(at) {
    if (!this.online) return null
    const actual = this.panes.map(p => round(p.transmission))
    const anyTransition = this.panes.some(p => p.inTransition)
    if (anyTransition) {
      return this.nextFrame({ at, stage: 'transition', actual })
    }
    return this.nextFrame({
      at,
      stage: 'stable',
      target: this.panes[0].levels[this.panes[0].levelIndex],
      actual,
    })
  }

  disconnect(at) {
    this.online = false
    this.disconnectedAt = at
    return this.nextFrame({ at, stage: 'offline' })
  }

  // 重连：以新 boot 重新计数，并把物理上已经走到的真实状态同步回来。
  reconnect(at, newBoot) {
    this.online = true
    this.bootId = newBoot
    this.seq = 0
    this.disconnectedAt = null
    return this.nextFrame({
      at,
      stage: 'hello',
      actual: this.panes.map(p => round(p.transmission)),
      targets: this.panes.map(p => p.targetIndex),
    })
  }

  snapshot() {
    return {
      id: this.id,
      mode: this.mode,
      boot: this.bootId,
      seq: this.seq,
      online: this.online,
      disconnectedAt: this.disconnectedAt,
      panes: this.panes.map(p => p.snapshot()),
    }
  }
}

// 旧驱动：物理共线，一条命令整组改到同一档。
export class GroupDriver extends WindowDriver {
  constructor(spec) {
    super({ ...spec, mode: 'group' })
  }

  dispatch(targets) {
    const index = typeof targets === 'number' ? targets : targets[this.panes[0].id]
    const accepted = {}
    for (const p of this.panes) accepted[p.id] = p.command(index)
    return accepted
  }
}

// 新驱动：可分片，targets 为 { paneId: levelIndex }。
export class PaneDriver extends WindowDriver {
  constructor(spec) {
    super({ ...spec, mode: 'pane' })
  }

  dispatch(targets) {
    const accepted = {}
    for (const p of this.panes) {
      if (targets[p.id] !== undefined) accepted[p.id] = p.command(targets[p.id])
    }
    return accepted
  }
}

const round = v => Math.round(v * 1000) / 1000
