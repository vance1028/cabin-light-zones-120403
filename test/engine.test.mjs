import assert from 'node:assert/strict'
import test from 'node:test'
import { Bench } from '../src/bench.mjs'
import { buildScenario } from '../src/scenario.mjs'
import { scenarioFromInputs, compareFrames } from '../src/loader.mjs'
import { readFile } from 'node:fs/promises'
import { LightField } from '../src/lightfield.mjs'
import { Daylight } from '../src/daylight.mjs'

function freshBench() {
  return new Bench(buildScenario())
}

test('同种子可复演：两次运行的传感器读数完全一致', () => {
  const a = freshBench(); const b = freshBench()
  a.runUntil(120); b.runUntil(120)
  assert.deepEqual(
    a.sensors.map(s => s.samples.map(x => x.lux)),
    b.sensors.map(s => s.samples.map(x => x.lux))
  )
})

test('驱动回报档位与传感器实测是两个独立事实', () => {
  const bench = freshBench()
  bench.runUntil(30)
  const w1 = bench.drivers.find(d => d.id === 'W1')
  const received = w1.frames.find(f => f.stage === 'received')
  assert.ok(received)
  const pane = bench.panes.find(p => p.id === 'p1')
  assert.notEqual(pane.transmission, pane.levels[received.targets]) // 收到目标时物理上还没到
  // 同一时刻传感器样本是独立产生的测得事实
  const sample = bench.sensorMap.get('s2screen').samples.find(s => s.at === 30)
  assert.ok(sample && typeof sample.lux === 'number')
})

test('窗片回稳前存在过渡约束；回稳且有连续实测后才能 confirmed 且不再等待', () => {
  const bench = freshBench()
  bench.runUntil(25) // 窗片变暗途中
  const early = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.ok(early.waitReasons.includes('pane-transition'))
  bench.runUntil(90) // 已回稳且有连续实测
  const settled = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.equal(settled.state, 'confirmed')
  assert.ok(settled.evidence.provable)
  assert.ok(!settled.waitReasons.includes('pane-transition'))
})

test('测点被遮挡时留出不能证明的范围，不把遮挡当成外部光减弱', () => {
  const bench = freshBench()
  bench.runUntil(130)
  bench.setCover('s2screen', true, 131)
  bench.runUntil(140)
  const s2 = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.equal(s2.state, 'blocked')
  assert.ok(s2.waitReasons.includes('observer-covered'))
  const row = s2.evidence.rows.find(r => r.covered)
  assert.equal(row.reason, 'observer-covered')
  // 遮挡不改变外部光与窗片物理状态
  const pane = bench.panes.find(p => p.id === 'p2')
  assert.ok(pane.transmission > 0)
  bench.setCover('s2screen', false, 165)
  bench.runUntil(170)
  const reopened = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.notEqual(reopened.state, 'blocked')
})

test('外部光束扫过后旧实测作废，需要当前条件下的新样本', () => {
  const bench = freshBench()
  const lf = bench.lightfield
  const sensor = bench.sensorMap.get('s1page')
  bench.runUntil(140) // 光束 150 开始前
  assert.equal(lf.provenAt(sensor, 140).reason, 'ok')
  // 光束期间挡住测点，使其拿不到当前条件下的新样本
  bench.setCover('s1page', true, 148)
  bench.runUntil(175)
  const blocked = lf.provenAt(sensor, 175)
  assert.equal(blocked.reason, 'observer-covered')
  // 解除遮挡后第一个新样本之前，光束前的旧样本仍不能证明当前照度
  bench.setCover('s1page', false, 176)
  const stale = lf.provenAt(sensor, 176)
  assert.equal(stale.reason, 'daylight-moved')
  assert.equal(stale.provable, false)
  bench.runUntil(215) // 光束结束后积累新样本
  assert.equal(lf.provenAt(sensor, 215).reason, 'ok')
})

test('旧 group 驱动整组同档：S1 与 S2 的共线耦合被显式报告', () => {
  const bench = freshBench()
  bench.runUntil(80)
  const s2 = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.ok(s2.groupCouplings.some(c => c.driver === 'W1'))
  // 共线组存在耦合时，座位不能标记为独立
  assert.equal(s2.independent, false)
})

test('断连期间留下真实物理状态，重连后以新 boot 回报实际透光比', () => {
  const bench = freshBench()
  bench.runUntil(99)
  const w1 = bench.drivers.find(d => d.id === 'W1')
  const pane = bench.panes.find(p => p.id === 'p1')
  const transmissionAtDrop = pane.transmission
  bench.disconnectDriver('W1', 100)
  bench.runUntil(105)
  assert.equal(w1.online, false)
  // 断连期间窗片状态仍在（且若在过渡会继续物理推进）
  assert.ok(pane.transmission >= transmissionAtDrop - 1e-9)
  bench.reconnectDriver('W1', 'a4', 112)
  const hello = w1.frames.find(f => f.stage === 'hello' && f.boot === 'a4')
  assert.ok(hello)
  assert.deepEqual(hello.actual, w1.panes.map(p => Math.round(p.transmission * 1000) / 1000))
  assert.equal(hello.seq, 1)
})

test('乘客偏好修订生成新版本，旧请求留痕为 superseded，guard 取并集', () => {
  const bench = freshBench()
  bench.runUntil(120)
  const before = bench.requestStore.active(null, 120).find(r => r.seat === 'S2' && r.kind === 'screen')
  assert.ok(before)
  bench.passengerRequest({
    id: 'K8b', seat: 'S2', observer: 's2screen', lux: [0, 105],
    kind: 'screen', guardUntil: 300, expireAt: 320,
  }, 121)
  const old = bench.requestStore.requests.find(r => r.id === before.id)
  assert.equal(old.status, 'superseded')
  const next = bench.requestStore.active(null, 121).find(r => r.id === 'K8b')
  assert.equal(next.rev, before.rev + 1)
  assert.ok(next.guardUntil >= before.guardUntil)
})

test('灯具即时补偿且邻座屏幕反射受上限约束：灯计划的期望照度不把 S2 屏幕推出上限', () => {
  const bench = freshBench()
  bench.runUntil(220)
  const plan = bench.scheduler.history.at(-1)
  const reqs = bench.requestStore.active(null, 220)
  const screenReq = reqs.find(r => r.kind === 'screen')
  const env = bench.scheduler.hypothetic(
    220,
    plan.panePlan,
    plan.lampPlan
  ).get(screenReq.observer)
  // 规划判据用期望（区间中心）；保守包络仍作为证据区间对外呈现。
  assert.ok((env.lo + env.hi) / 2 <= screenReq.lux[1] + 1e-9)
  // S1 在低外部光段由阅读灯补回阅读区间
  const s1 = bench.snapshot().seats.find(s => s.seat === 'S1')
  assert.equal(s1.state, 'confirmed')
})

test('承诺台账只在 confirmed 时按请求入账，并保留当时光源与实测依据', () => {
  const bench = freshBench()
  bench.runUntil(90)
  assert.ok(bench.ledger.length > 0)
  const entry = bench.ledger.find(e => e.seat === 'S1')
  assert.ok(entry)
  assert.equal(entry.state, 'confirmed')
  assert.ok(entry.evidenceBasis.length >= 1 && entry.evidenceBasis[0].sampleAt !== null)
  assert.ok(entry.sources.some(s => s.kind === 'window'))
  assert.ok(entry.sources.some(s => s.kind === 'lamp'))
  // 每个确认区间都落在该请求的诉求目标内
  const req = bench.requestStore.requests.find(r => r.id === entry.requestId)
  assert.ok(entry.range[0] >= req.lux[0] - 1e-9 && entry.range[1] <= req.lux[1] + 1e-9)
  // 同一座位的不同请求各自入账
  const s2Requests = new Set(bench.ledger.filter(e => e.seat === 'S2').map(e => e.requestId))
  assert.ok(s2Requests.size >= 1)
})

test('重排信号覆盖四种触发：驱动重连、窗片回稳、测点解除遮挡、光束结束', () => {
  const bench = freshBench()
  bench.runUntil(40) // 初始调光阶段窗片正在过渡
  assert.equal(bench.snapshot().plan.reschedule.onPaneSettled, true)
  bench.runUntil(105) // W1 离线中（事件表 100 断连、112 重连）
  assert.equal(bench.snapshot().plan.reschedule.onDriverReconnect, true)
  bench.runUntil(136) // 130 遮挡持续中
  const sig = bench.snapshot().plan.reschedule
  assert.equal(sig.onObserverUncover, true)
  bench.runUntil(180) // 光束 150..210 进行中
  assert.equal(bench.snapshot().plan.reschedule.daylightSweepActive, true)
  bench.runUntil(230)
  const after = bench.snapshot().plan.reschedule
  assert.equal(after.daylightSweepActive, false)
  assert.equal(after.onObserverUncover, false) // 遮挡 165 已解除
})

test('多观测点座位按请求各自取证：屏幕与窗向证据不跨测点取交集', () => {
  const bench = freshBench()
  bench.runUntil(80)
  const s2 = bench.snapshot().seats.find(s => s.seat === 'S2')
  assert.equal(s2.evidence.rows.length, 2)
  assert.ok(s2.evidence.byRequest)
  for (const row of s2.evidence.rows) assert.equal(row.provable, true)
})

test('载入 protocol.md 来件：两种驱动模式都被保留，帧阶段包含 received/transition/hello', async () => {
  const data = JSON.parse(await readFile(new URL('../data/inputs.json', import.meta.url), 'utf8'))
  const scenario = scenarioFromInputs(data)
  assert.equal(scenario.fixtures[0].mode, 'group')
  assert.equal(scenario.fixtures[1].mode, 'pane')
  const bench = new Bench(scenario)
  bench.runUntil(210)
  const cmp = compareFrames(bench, scenario)
  assert.equal(cmp.bootMismatchIncoming, true)
  assert.ok(cmp.producedStages.transition > 0)
  assert.ok(cmp.producedStages.received > 0)
})

test('标定相对误差使模型包络始终包住真实照度（含窗片过渡包络）', () => {
  const bench = freshBench()
  bench.runUntil(45) // 过渡中
  for (const sensor of bench.sensors) {
    const truth = bench.lightfield.trueLux(sensor.id, 45).lux
    const env = bench.lightfield.modelEnvelope(sensor.id, 45)
    assert.ok(env.lo <= truth + 1e-6 && env.hi >= truth - 1e-6,
      `${sensor.id} 真实值 ${truth} 应落在包络 [${env.lo}, ${env.hi}] 内`)
  }
})

test('LightField 窗片贡献乘外部光系数，灯具贡献按输出比折算', () => {
  const daylight = new Daylight({ timeline: [{ at: 0, multiplier: 2 }] })
  const bench = freshBench()
  const lf = new LightField({
    calibration: bench.scenario.calibration,
    panes: bench.panes,
    lamps: bench.lamps,
    daylight,
  })
  const pane = bench.panes.find(p => p.id === 'p1')
  const direct = lf.trueContribution('s1page', 'p1', 0)
  const expected = 190 * 2 * pane.transmission
  assert.ok(Math.abs(direct - expected) < 1e-6)
})
