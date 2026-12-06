// 调度器：每拍依据“证据区间”（而非真实照度或目标档位）决定可兑现的动作。
// 设计原则：
//  - 旧 group 驱动整组同档，冲突诉求显式记录，不假装同时满足；
//  - 收到目标档位只等于 received，实测证据到位前只能 waiting；
//  - 灯具即时补偿，也可即时下调；邻座反射通过标定关系参与可行性检查；
//  - 驱动离线 / 窗片过渡 / 测点遮挡期间，明确哪些座位仍可独立继续。
// 节拍分两阶段：run() 只规划并下发命令；evaluate() 在采样后按实测分类。

const STATE_RANK = { confirmed: 0, waiting: 1, blocked: 2, violated: 3 }

export class Scheduler {
  constructor({ drivers, lamps, lightfield, sensorMap, requestStore, daylight }) {
    this.drivers = drivers
    this.lamps = lamps
    this.lightfield = lightfield
    this.sensorMap = sensorMap
    this.requestStore = requestStore
    this.daylight = daylight
    this.history = []
  }

  // 假设窗片档位 / 灯具输出下的测点模型包络，不改动真实设备。
  hypothetic(t, paneLevels, lampOutputs) {
    const row = this.lightfield.calibration.map(cal => {
      let lo = 0
      let hi = 0
      for (const [sourceId, g] of Object.entries(cal.influence)) {
        const pane = this.lightfield.panes.get(sourceId)
        if (pane) {
          const idx = paneLevels[sourceId] ?? pane.levelIndex
          const trans = pane.levels[idx]
          const ext = this.lightfield.daylight.exteriorAt(t, pane)
          const span = Math.abs(g * ext * trans) * this.lightfield.gainRelErr
          lo += Math.max(0, g * ext * trans - span)
          hi += g * ext * trans + span
        } else {
          const out = lampOutputs[sourceId] ?? this.lightfield.lamps.get(sourceId)?.output ?? 0
          const span = Math.abs(g * out) * this.lightfield.gainRelErr
          lo += Math.max(0, g * out - span)
          hi += g * out + span
        }
      }
      return { id: cal.id, lo: lo - cal.errLux, hi: hi + cal.errLux }
    })
    return new Map(row.map(r => [r.id, r]))
  }

  // 规划可行性：用区间中心（期望照度）判断目标是否可达；
  // 保守包络只用于对外“可证明”分类，不用于否掉物理上可行的档位。
  envelopeSatisfies(env, req) {
    const center = (env.lo + env.hi) / 2
    return center >= req.lux[0] - 1e-9 && center <= req.lux[1] + 1e-9
  }

  panesForRequest(req, paneIds) {
    return paneIds.filter(id => (this.lightfield.influence(req.observer, id) ?? 0) > 0)
  }

  // 窗片档位计划。迟滞：当前目标档仍可行时不换目标。
  planDriver(driver, t, reqs, lampOutputs) {
    const paneIds = driver.panes.map(p => p.id)
    const paneConstraints = new Map()
    for (const req of reqs) {
      if (req.paneMinIndex === null) continue
      for (const paneId of this.panesForRequest(req, paneIds)) {
        paneConstraints.set(paneId, Math.max(paneConstraints.get(paneId) ?? 0, req.paneMinIndex))
      }
    }
    const feasibleAt = levels => {
      const env = this.hypothetic(t, levels, lampOutputs)
      return reqs.every(r => this.envelopeSatisfies(env.get(r.observer), r))
    }
    if (driver.mode === 'group') {
      const levelCount = driver.panes[0].levels.length
      const floor = Math.max(0, ...paneConstraints.values())
      const current = driver.panes[0].targetIndex
      if (current >= floor && feasibleAt(Object.fromEntries(paneIds.map(id => [id, current])))) {
        return { index: current, conflict: null }
      }
      for (let idx = floor; idx < levelCount; idx++) {
        if (feasibleAt(Object.fromEntries(paneIds.map(id => [id, idx])))) {
          return { index: idx, conflict: null }
        }
      }
      return { index: floor, conflict: 'group-conflict' }
    }
    const targets = {}
    const conflicts = []
    for (const pane of driver.panes) {
      const floor = paneConstraints.get(pane.id) ?? 0
      const related = reqs.filter(r => this.panesForRequest(r, [pane.id]).length)
      const feasible = idx => {
        const env = this.hypothetic(t, { [pane.id]: idx }, lampOutputs)
        return related.every(r => this.envelopeSatisfies(env.get(r.observer), r))
      }
      if (pane.targetIndex >= floor && feasible(pane.targetIndex)) {
        targets[pane.id] = pane.targetIndex
        continue
      }
      let picked = floor
      let ok = false
      for (let idx = floor; idx < pane.levels.length; idx++) {
        if (feasible(idx)) {
          picked = idx
          ok = true
          break
        }
      }
      targets[pane.id] = picked
      if (!ok) conflicts.push(`${pane.id}:no-feasible-level`)
    }
    return { targets, conflict: conflicts.length ? conflicts.join('|') : null }
  }

  // 灯具计划：在给定窗片档位上先纠正上限击穿（下调），再补偿下限不足（上调）。
  // 选灯原则：下调时优先压“对该观测点贡献大、对其他诉求观测点贡献小”的灯，
  // 保住高贡献灯留给真正需要它的座位；上调按贡献排序并做增量上限检查。
  planLamps(t, reqs, paneLevels) {
    const outputs = Object.fromEntries(this.lamps.map(l => [l.id, l.output]))
    const notes = []
    const envOf = observer => this.hypothetic(t, paneLevels, outputs).get(observer)
    const g = (observer, lampId) => this.lightfield.influence(observer, lampId)

    // 1) 下调：每轮选对被击穿观测点“净伤害”最大的灯压一档。
    for (const req of reqs) {
      for (let guard = 0; guard < 30; guard++) {
        if (envOf(req.observer).hi <= req.lux[1] + 1e-9) break
        const choice = this.lamps
          .filter(l => outputs[l.id] > 0 && l.availableAt(t) && g(req.observer, l.id) > 0)
          .map(l => {
            const own = g(req.observer, l.id) * outputs[l.id]
            // 外溢占自身贡献比例越高，越该先被压低，把低外溢灯留给别的座位。
            const spill = reqs
              .filter(r => r !== req)
              .reduce((sum, r) => sum + g(r.observer, l.id) * outputs[l.id], 0)
            return { lamp: l, score: own === 0 ? Infinity : spill / own }
          })
          .sort((a, b) => b.score - a.score)[0]
        if (!choice) break
        outputs[choice.lamp.id] = Math.max(0, round(outputs[choice.lamp.id] - 0.15))
      }
    }

    // 2) 上调：按对缺光观测点的贡献从大到小逐档补光，增量击穿任一上限即换下一只灯。
    for (const req of reqs) {
      if (envOf(req.observer).lo >= req.lux[0] - 1e-9) continue
      const candidates = this.lamps
        .filter(l => l.availableAt(t))
        .map(l => ({ lamp: l, gain: g(req.observer, l.id) }))
        .filter(c => c.gain > 0)
        .sort((a, b) => b.gain - a.gain)
      for (const { lamp } of candidates) {
        for (const step of [0.2, 0.34, 0.5, 0.67, 1]) {
          if (step <= outputs[lamp.id] + 1e-9) continue
          const delta = step - outputs[lamp.id]
          // 用点估计（期望贡献）判断可行性：包络区间用于对外证明，
          // 若用包络上沿做规划，保守误差会把物理上可行的灯位全部否掉。
          const blocked = reqs.some(r => {
            const gi = g(r.observer, lamp.id)
            if (gi <= 0) return false
            const center = (envOf(r.observer).lo + envOf(r.observer).hi) / 2
            const meanHeadroom = r.lux[1] - center
            return gi * delta > meanHeadroom + 1e-9
          })
          if (blocked) break
          outputs[lamp.id] = step
          if (envOf(req.observer).lo >= req.lux[0] - 1e-9) break
        }
        if (envOf(req.observer).lo >= req.lux[0] - 1e-9) break
      }
      if (envOf(req.observer).lo < req.lux[0] - 1e-9) notes.push(`${req.seat}:lamp-insufficient`)
    }
    return { outputs, notes }
  }

  // 分类以实测样本点估计为准（仪表读数本身），errLux 包络作为置信宽度展示；
  // 没有实测（遮挡/光束移动/样本缺失）时不能 confirmed，只能 blocked/waiting。
  classify(req, evidence) {
    if (!evidence.provable) return 'blocked'
    const row = evidence.rows?.[0]
    const sample = row?.observed?.sample
    if (!sample) return 'blocked'
    const value = sample.lux
    if (value < req.lux[0] || value > req.lux[1]) return 'violated'
    return 'confirmed'
  }

  rescheduleSignals(t, changedAt) {
    return {
      onDriverReconnect: this.drivers.some(d => !d.online),
      onPaneSettled: this.drivers.some(d => d.panes.some(p => p.inTransition)),
      onObserverUncover: [...this.sensorMap.values()].some(s => s.covered),
      preferenceRevisionAt: changedAt,
      daylightSweepActive: this.daylight.sweepState(t).active,
    }
  }

  // 阶段一：规划与命令生成（采样前，不评估证据）。
  run(t, { changedAt = null } = {}) {
    const reqs = this.requestStore.active(null, t)
    const currentLamps = Object.fromEntries(this.lamps.map(l => [l.id, l.output]))
    // 先在当前灯位上确定窗片档位，再在该窗片计划上全量重算灯具；
    // 窗片变暗后灯可以重新点亮，窗片变亮后灯会自动下调以守住上限。
    const driverPlans = this.drivers.map(driver => ({
      driver,
      plan: this.planDriver(driver, t, reqs, currentLamps),
    }))
    const paneLevels = flattenPlans(driverPlans)
    const lampPlan = this.planLamps(t, reqs, paneLevels)

    const commands = []
    for (const { driver, plan } of driverPlans) {
      if (!driver.online) {
        commands.push({ driver: driver.id, type: 'window', deferred: true, reason: 'driver-offline' })
        continue
      }
      // 过渡保护：无偏好/重连事件时不打断正在进行的物理过渡。
      if (driver.panes.some(p => p.inTransition) && changedAt === null) {
        commands.push({ driver: driver.id, type: 'window', deferred: true, reason: 'pane-transition' })
        continue
      }
      if (driver.mode === 'group') {
        if (!driver.panes.every(p => p.targetIndex === plan.index)) {
          commands.push({ driver: driver.id, type: 'window', targets: plan.index })
        }
      } else {
        const diff = Object.fromEntries(
          Object.entries(plan.targets).filter(([id, idx]) =>
            driver.panes.find(p => p.id === id).targetIndex !== idx)
        )
        if (Object.keys(diff).length) commands.push({ driver: driver.id, type: 'window', targets: diff })
      }
    }
    const lampChanges = {}
    for (const lamp of this.lamps) {
      const want = lampPlan.outputs[lamp.id]
      if (want !== undefined && Math.abs(want - lamp.output) > 1e-9 && lamp.availableAt(t)) {
        lampChanges[lamp.id] = round(want)
      }
    }
    if (Object.keys(lampChanges).length) commands.push({ driver: 'Lamp', type: 'lamp', targets: lampChanges })

    const conclusion = {
      at: t,
      commands,
      conflicts: driverPlans.filter(d => d.plan.conflict).map(d => ({ driver: d.driver.id, reason: d.plan.conflict }))
        .concat(lampPlan.notes.map(n => ({ driver: 'Lamp', reason: n }))),
      reschedule: this.rescheduleSignals(t, changedAt),
      lampPlan: lampPlan.outputs,
      panePlan: paneLevels,
      seats: [],
    }
    this.history.push(conclusion)
    return conclusion
  }

  // 阶段二：采样后按实测证据，逐请求分类并汇总到座位。
  evaluate(t) {
    const reqs = this.requestStore.active(null, t)
    const buckets = new Map()
    for (const req of reqs) {
      const observer = this.sensorMap.get(req.observer)
      const evidence = this.lightfield.seatEvidence([observer], t)
      const state = this.classify(req, evidence)
      const relatedDrivers = this.drivers.filter(d =>
        d.panes.some(p => (this.lightfield.influence(req.observer, p.id) ?? 0) > 0))
      const transitioning = relatedDrivers.some(d => d.panes.some(p => p.inTransition))
      const offline = relatedDrivers.some(d => !d.online)
      const covered = observer.isCoveredAt(t)
      const daylightMoved = evidence.rows?.some(r => r.reason === 'daylight-moved')

      const waitReasons = [...new Set([
        transitioning && 'pane-transition',
        offline && 'driver-offline',
        covered && 'observer-covered',
        daylightMoved && 'daylight-moved',
        state === 'waiting' && 'evidence-pending',
        state === 'blocked' && (evidence.reason ?? 'evidence-unavailable'),
      ].filter(Boolean))]

      const groupCouplings = []
      for (const d of relatedDrivers) {
        if (d.mode !== 'group') continue
        const mates = reqs.filter(r => r.id !== req.id &&
          d.panes.some(p => (this.lightfield.influence(r.observer, p.id) ?? 0) > 0))
        if (mates.length) groupCouplings.push({ driver: d.id, seats: [...new Set(mates.map(m => m.seat))] })
      }
      const independent = state === 'confirmed' && groupCouplings.length === 0 &&
        !transitioning && !offline && !covered && !daylightMoved

      const entry = {
        seat: req.seat, requestId: req.id, kind: req.kind, observer: req.observer,
        target: req.lux, guardUntil: req.guardUntil, state, independent, evidence,
        waitReasons, groupCouplings,
        nextActions: this.nextActions(req, state, { transitioning, offline, covered, daylightMoved, t }),
      }
      if (!buckets.has(req.seat)) buckets.set(req.seat, [])
      buckets.get(req.seat).push(entry)
    }

    const seats = [...buckets.entries()].map(([seat, entries]) => {
      const worst = entries.reduce((a, b) => (STATE_RANK[a.state] >= STATE_RANK[b.state] ? a : b))
      return {
        seat,
        requestId: worst.requestId,
        kind: worst.kind,
        observer: worst.observer,
        target: worst.target,
        guardUntil: worst.guardUntil,
        requests: entries.map(e => ({ id: e.requestId, kind: e.kind, lux: e.target, guardUntil: e.guardUntil })),
        state: worst.state,
        independent: entries.every(e => e.independent),
        waitReasons: [...new Set(entries.flatMap(e => e.waitReasons))],
        groupCouplings: worst.groupCouplings,
        nextActions: worst.nextActions,
        // 逐请求的状态与证据，供台账只在该请求真正 confirmed 时入账。
        perRequest: entries.map(e => ({
          id: e.requestId, state: e.state, evidence: e.evidence, observer: e.observer,
        })),
        evidence: {
          provable: entries.every(e => e.evidence.provable),
          reason: worst.evidence.reason,
          rows: entries.flatMap(e => e.evidence.rows ?? []),
          byRequest: Object.fromEntries(entries.map(e => [e.requestId, e.evidence])),
        },
      }
    })
    const evaluation = { at: t, seats, reschedule: this.rescheduleSignals(t, null) }
    if (this.history.length) this.history.at(-1).seats = seats
    return evaluation
  }

  nextActions(req, state, ctx) {
    const actions = []
    if (ctx.offline) actions.push({ action: 'wait-driver', detail: '驱动离线，重连后按真实状态重新同步' })
    if (ctx.covered) actions.push({ action: 'uncover-or-zone-sensor', detail: '测点遮挡，值班员可改选另一光源或等待解除遮挡' })
    if (ctx.daylightMoved) actions.push({ action: 'wait-fresh-sample', detail: '光束已移动，旧实测作废，等待当前条件下的新样本' })
    if (ctx.transitioning) actions.push({ action: 'wait-settle', detail: '窗片过渡中，需等待实测样本确认' })
    const lampId = this.lamps.find(l => l.availableAt(ctx.t))?.id
    if (lampId && (state === 'waiting' || state === 'violated')) {
      actions.push({ action: 'reading-lamp-adjust', lamp: lampId, detail: '即时补光或下调，注意邻座屏幕反射' })
    }
    if (state === 'confirmed') actions.push({ action: 'hold', detail: '维持当前光源与承诺时段' })
    if (!actions.length) actions.push({ action: 're-plan', detail: '依据最新证据重新安排光源' })
    return actions
  }
}

function flattenPlans(driverPlans) {
  const paneLevels = {}
  for (const { driver, plan } of driverPlans) {
    if (driver.mode === 'group') {
      for (const p of driver.panes) paneLevels[p.id] = plan.index
    } else {
      Object.assign(paneLevels, plan.targets)
    }
  }
  return paneLevels
}

const round = v => Math.round(v * 1000) / 1000
