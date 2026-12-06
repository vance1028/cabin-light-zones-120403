// 台架主体：虚拟时钟、设备装配、事件队列、逐拍采样与调度、承诺台账。
// 台架只产生合成亮度与合成设备，不连接任何真实航空系统。
import { makeRng } from './rng.mjs'
import { Daylight } from './daylight.mjs'
import { GroupDriver, PaneDriver, Pane } from './electrochromic.mjs'
import { LampDriver, ReadingLamp } from './lamp.mjs'
import { Sensor } from './sensor.mjs'
import { LightField } from './lightfield.mjs'
import { RequestStore } from './requests.mjs'
import { Scheduler } from './scheduler.mjs'

export class Bench {
  constructor(scenario, { sampleEvery = 1, maxLedger = 4000 } = {}) {
    this.scenario = scenario
    this.rng = makeRng(scenario.seed ?? 1)
    this.sampleEvery = sampleEvery
    this.maxLedger = maxLedger
    this.t = 0
    this.eventQueue = [...(scenario.events ?? [])].sort((a, b) => a.at - b.at)
    this.eventLog = []

    this.daylight = new Daylight(scenario.daylight ?? {})
    this.panes = []
    this.drivers = scenario.fixtures.map(f => this.buildDriver(f))
    this.lamps = (scenario.lamps ?? []).map(s => new ReadingLamp(s))
    this.lampDriver = new LampDriver({ id: 'Lamp', lamps: this.lamps })
    this.sensors = (scenario.sensors ?? []).map(s => new Sensor(s))
    this.sensorMap = new Map(this.sensors.map(s => [s.id, s]))
    this.lightfield = new LightField({
      calibration: scenario.calibration,
      panes: this.panes,
      lamps: this.lamps,
      daylight: this.daylight,
    })
    this.requestStore = new RequestStore()
    this.scheduler = new Scheduler({
      drivers: this.drivers,
      lamps: this.lamps,
      lightfield: this.lightfield,
      sensorMap: this.sensorMap,
      requestStore: this.requestStore,
      daylight: this.daylight,
    })
    this.ledger = []
    this.attendantHold = { lampOverrides: {} }
    this._loadInitialRequests()
  }

  buildDriver(f) {
    const panes = f.sources
      ? f.sources.map((id, i) => new Pane({
        id,
        levels: f.levels,
        clearToDark: f.clearToDark,
        darkToClear: f.darkToClear,
        azimuth: f.azimuths?.[i] ?? 20 + i * 4,
      }))
      : f.panes.map(p => new Pane(p))
    this.panes.push(...panes)
    const Ctor = f.mode === 'group' ? GroupDriver : PaneDriver
    return new Ctor({ id: f.id, panes, bootId: f.bootId ?? `${f.id}-boot-1` })
  }

  _loadInitialRequests() {
    for (const req of this.scenario.requests ?? []) {
      this.eventQueue.push({ at: req.at, type: 'request', request: req })
    }
    this.eventQueue.sort((a, b) => a.at - b.at)
  }

  // ---- 对外动作（乘客设备 / 值班员） ----
  passengerRequest(req, at = this.t) {
    const stored = this.requestStore.add(req, at)
    this.eventLog.push({ at, type: 'request', request: { ...stored } })
    return stored
  }

  setCover(sensorId, covered, at = this.t) {
    const sensor = this.sensorMap.get(sensorId)
    if (!sensor) throw new Error(`未知测点 ${sensorId}`)
    sensor.setCovered(at, covered)
    this.eventLog.push({ at, type: 'cover', sensor: sensorId, covered })
  }

  attendantLamp(lampId, output, at = this.t) {
    const lamp = this.lamps.find(l => l.id === lampId)
    if (!lamp) throw new Error(`未知灯具 ${lampId}`)
    const result = lamp.setOutput(output, at)
    this.lampDriver.command({ [lampId]: output }, at)
    this.attendantHold.lampOverrides[lampId] = at
    this.eventLog.push({ at, type: 'attendant-lamp', lamp: lampId, output, ...result })
    return result
  }

  disconnectDriver(driverId, at = this.t) {
    const driver = this.drivers.find(d => d.id === driverId)
    if (!driver) throw new Error(`未知驱动 ${driverId}`)
    const frame = driver.disconnect(at)
    this.eventLog.push({ at, type: 'driver-disconnect', driver: driverId, frame })
  }

  reconnectDriver(driverId, bootId, at = this.t) {
    const driver = this.drivers.find(d => d.id === driverId)
    if (!driver) throw new Error(`未知驱动 ${driverId}`)
    const frame = driver.reconnect(at, bootId)
    this.eventLog.push({ at, type: 'driver-reconnect', driver: driverId, frame })
  }

  _applyEvent(ev) {
    switch (ev.type) {
      case 'request':
        this.passengerRequest(ev.request, ev.at)
        break
      case 'cover':
        this.setCover(ev.sensor, ev.covered, ev.at)
        break
      case 'attendant-lamp':
        this.attendantLamp(ev.lamp, ev.output, ev.at)
        break
      case 'driver-disconnect':
        this.disconnectDriver(ev.driver, ev.at)
        break
      case 'driver-reconnect':
        this.reconnectDriver(ev.driver, ev.bootId, ev.at)
        break
      default:
        throw new Error(`未知事件类型 ${ev.type}`)
    }
  }

  // 推进 dt 个虚拟秒。节拍顺序很重要：
  // 事件 → 窗片物理推进 → 调度并下发命令（灯具即时生效）→ 采样（测得新事实）→ 评估入账。
  // 这样传感器采到的永远包含本拍已兑现的光源状态，证据不会自相矛盾。
  tick(dt = 1) {
    const from = this.t
    const to = this.t + dt
    const logSize = this.eventLog.length
    // 落在区间内的事件按序生效。
    while (this.eventQueue.length && this.eventQueue[0].at <= to) {
      this._applyEvent(this.eventQueue.shift())
    }
    const hadEvent = this.eventLog.length > logSize
    for (const pane of this.panes) pane.update(dt)
    for (const driver of this.drivers) {
      if (driver.online && driver.panes.some(p => p.inTransition)) driver.report(to)
    }
    this.t = to

    // 本拍内任何偏好/遮挡/驱动事件都允许打断过渡锁，重新安排光源。
    const changedAt = hadEvent ? this.t : null
    const plan = this.scheduler.run(this.t, { changedAt })
    this._execute(plan)

    // 采样：只记录测得事实，遮挡样本照样记录并标注。
    if (this.t % this.sampleEvery === 0) {
      for (const sensor of this.sensors) {
        const truth = this.lightfield.trueLux(sensor.id, this.t)
        sensor.sample(this.t, truth.lux, this.rng, this.daylight.sweepState(this.t).active)
      }
    }

    // 用本拍最新实测重新评估并写入承诺台账。
    const evaluation = this.scheduler.evaluate(this.t)
    this._commit(evaluation)
    return this.snapshot()
  }

  _execute(plan) {
    for (const cmd of plan.commands) {
      if (cmd.type === 'window' && !cmd.deferred) {
        const driver = this.drivers.find(d => d.id === cmd.driver)
        driver.command(cmd.targets, this.t)
      }
      if (cmd.type === 'lamp') {
        this.lampDriver.command(cmd.targets, this.t)
      }
    }
  }

  // 承诺台账：只有该请求真正 confirmed（证据区间落在诉求内）才入账，
  // 并保留当时的光源状态与实测样本依据，可按当时事实复盘。
  _commit(evaluation) {
    for (const seat of evaluation.seats) {
      for (const per of seat.perRequest ?? []) {
        if (per.state !== 'confirmed') continue
        const row = per.evidence.rows?.[0]
        if (!row || row.covered || !row.observed) continue
        const reqBrief = seat.requests.find(r => r.id === per.id)
        const prev = this.ledger.findLast?.(e => e.requestId === per.id && e.state === 'confirmed')
        this.ledger.push({
          at: this.t,
          seat: seat.seat,
          requestId: per.id,
          state: 'confirmed',
          observer: row.observed.sample.id,
          range: [row.lo, row.hi],
          target: reqBrief.lux,
          guardUntil: reqBrief.guardUntil,
          sources: this.sourceBasis(seat),
          evidenceBasis: [{ observer: row.observed.sample.id, sampleAt: row.observed.at }],
          independent: seat.independent,
          reaffirmed: Boolean(prev),
        })
      }
      if (this.ledger.length > this.maxLedger) this.ledger.splice(0, this.ledger.length - this.maxLedger)
    }
  }

  sourceBasis(seat) {
    const out = []
    for (const pane of this.panes) {
      out.push({ source: pane.id, kind: 'window', transmission: pane.transmission, inTransition: pane.inTransition })
    }
    for (const lamp of this.lamps) out.push({ source: lamp.id, kind: 'lamp', output: lamp.output })
    return out
  }

  runUntil(time) {
    const snaps = []
    while (this.t < time) snaps.push(this.tick(1))
    return snaps
  }

  // ---- 界面快照：按座位给照度、实有效果、过渡约束与下一步动作 ----
  snapshot() {
    const seats = (this.scenario.seats ?? []).map(seat => {
      const reqs = this.requestStore.active(seat.id, this.t)
      const observers = seat.observers.map(id => this.sensorMap.get(id))
      const evidence = this.lightfield.seatEvidence(observers, this.t)
      const truth = observers.map(s => ({
        observer: s.id,
        ...this.lightfield.trueLux(s.id, this.t),
        covered: s.isCoveredAt(this.t),
      }))
      const planSeat = this.scheduler.history.at(-1)?.seats.find(s => s.seat === seat.id)
      // 多观测点证据优先采用调度器按请求分别取到的版本（含每个观测点一行）。
      const mergedEvidence = planSeat?.evidence?.byRequest
        ? { ...evidence, ...planSeat.evidence }
        : evidence
      return {
        seat: seat.id,
        observers: seat.observers,
        requests: reqs.map(r => ({ id: r.id, kind: r.kind, lux: r.lux, guardUntil: r.guardUntil })),
        trueIlluminance: truth, // 全知视角，界面上明确标注非实测证据
        evidence: mergedEvidence,
        state: planSeat?.state ?? (reqs.length ? 'no-evidence' : 'idle'),
        independent: planSeat?.independent ?? false,
        waitReasons: planSeat?.waitReasons ?? [],
        groupCouplings: planSeat?.groupCouplings ?? [],
        nextActions: planSeat?.nextActions ?? [{ action: 're-plan' }],
      }
    })
    return {
      t: this.t,
      daylight: {
        base: this.daylight.baseAt(this.t),
        sweep: this.daylight.sweepState(this.t),
      },
      drivers: this.drivers.map(d => d.snapshot()),
      lamps: this.lampDriver.snapshot(this.t),
      sensors: this.sensors.map(s => s.snapshot()),
      requests: this.requestStore.snapshot(),
      plan: this.scheduler.history.at(-1) ?? null,
      seats,
      ledgerTail: this.ledger.slice(-12),
      eventLog: this.eventLog.slice(-20),
      frames: this.driverFrames(),
    }
  }

  driverFrames() {
    return [
      ...this.drivers.flatMap(d => d.frames),
      ...this.lampDriver.frames,
    ].slice(-30)
  }
}
