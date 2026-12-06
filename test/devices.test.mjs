import assert from 'node:assert/strict'
import test from 'node:test'
import { Pane, GroupDriver, PaneDriver } from '../src/electrochromic.mjs'
import { ReadingLamp, LampDriver } from '../src/lamp.mjs'
import { Daylight } from '../src/daylight.mjs'
import { Sensor } from '../src/sensor.mjs'
import { makeRng } from '../src/rng.mjs'

test('电致变色窗：变深与变浅耗时不同，过渡按透光比线性推进', () => {
  const pane = new Pane({ id: 'p', levels: [0.25, 0.5, 0.9], clearToDark: 40, darkToClear: 20 })
  assert.equal(pane.command(0), true)
  pane.update(20)
  assert.equal(pane.inTransition, true)
  assert.equal(pane.transition.direction, 'darkening')
  const mid = pane.transmission
  assert.ok(mid > 0.25 && mid < 0.9)
  pane.update(20)
  assert.equal(pane.stable, true)
  assert.equal(pane.transmission, 0.25)

  // 反向（变浅）用另一套耗时。
  pane.command(2)
  assert.equal(pane.transition.duration, 20)
  pane.update(10)
  assert.equal(pane.inTransition, true)
  pane.update(10)
  assert.equal(pane.transmission, 0.9)
})

test('过渡中改目标会按新方向重算耗时；同目标命令不产生新过渡', () => {
  const pane = new Pane({ id: 'p', levels: [0.25, 0.5, 0.9], clearToDark: 40, darkToClear: 20 })
  assert.equal(pane.command(0), true)
  assert.equal(pane.command(0), false)
  pane.update(10)
  pane.command(2) // 中途改回最透明：由暗变浅
  assert.equal(pane.transition.direction, 'clearing')
  assert.equal(pane.transition.duration, 20)
})

test('旧 group 驱动：一条命令整组改到同一档；新 pane 驱动可分片', () => {
  const panes = [0, 1].map(i => new Pane({ id: `p${i}`, levels: [0.2, 0.5, 0.9], clearToDark: 30, darkToClear: 30 }))
  const group = new GroupDriver({ id: 'W1', panes, bootId: 'b1' })
  group.command(0, 5)
  assert.ok(group.frames.at(-1).stage === 'received')
  assert.deepEqual(panes.map(p => p.targetIndex), [0, 0])

  const solo = new Pane({ id: 'q', levels: [0.2, 0.5, 0.9], clearToDark: 30, darkToClear: 30 })
  const shard = new PaneDriver({ id: 'W2', panes: [solo], bootId: 'c1' })
  shard.command({ q: 2 }, 6)
  assert.equal(solo.targetIndex, 2)
})

test('驱动断连期间命令不可达，但窗片物理过渡继续；重连按新 boot 同步真实状态', () => {
  const pane = new Pane({ id: 'p', levels: [0.25, 0.5, 0.9], clearToDark: 40, darkToClear: 20 })
  const driver = new PaneDriver({ id: 'W2', panes: [pane], bootId: 'b1' })
  driver.command({ p: 0 }, 0)
  driver.disconnect(5)
  assert.equal(driver.online, false)
  const rejected = driver.command({ p: 2 }, 6)
  assert.equal(rejected.stage, 'unreachable')
  assert.equal(pane.targetIndex, 0) // 被拒命令未改变设备
  pane.update(40) // 物理上走完
  assert.equal(pane.transmission, 0.25)
  const hello = driver.reconnect(50, 'b2')
  assert.equal(hello.boot, 'b2')
  assert.equal(hello.seq, 1) // 新 boot 帧序号重新计数
  assert.deepEqual(hello.actual, [0.25]) // 回报的是物理真实状态
})

test('帧序号在同一 boot 内单调递增，hello 之后重置', () => {
  const pane = new Pane({ id: 'p', levels: [0.2, 0.6], clearToDark: 10, darkToClear: 10 })
  const driver = new GroupDriver({ id: 'W', panes: [pane], bootId: 'a3' })
  driver.command(0, 1)
  driver.command(1, 2)
  assert.deepEqual(driver.frames.map(f => f.seq), [1, 2])
  driver.reconnect(9, 'a4')
  assert.equal(driver.frames.at(-1).seq, 1)
})

test('阅读灯即时响应，时间窗外命令不兑现；灯具回报实际输出比', () => {
  const lamp = new ReadingLamp({ id: 'l', windows: [{ from: 10, to: 20 }] })
  assert.equal(lamp.setOutput(0.8, 5).applied, false)
  assert.equal(lamp.output, 0)
  assert.equal(lamp.setOutput(0.8, 12).applied, true)
  assert.equal(lamp.output, 0.8)
  const driver = new LampDriver({ id: 'Lamp', lamps: [lamp] })
  const frame = driver.command({ l: 0.5 }, 13)
  assert.equal(frame.stage, 'direct')
  assert.equal(frame.actual.l.output, 0.5)
})

test('日光光束只在时间窗内按方位角影响对应窗片', () => {
  const daylight = new Daylight({
    timeline: [{ at: 0, multiplier: 1 }],
    beam: { start: 10, end: 20, fromAzimuth: 0, toAzimuth: 10, width: 5, peak: 0.8 },
  })
  assert.equal(daylight.beamAddAt(5, 0), 0)
  const atCenter = daylight.beamAddAt(10, 0)
  assert.ok(Math.abs(atCenter - 0.8) < 1e-9)
  assert.ok(daylight.beamAddAt(15, 100) < 0.01) // 远离光束中心
  assert.equal(daylight.sweepHitsBetween({ azimuth: 0 }, 0, 30), true)
  assert.equal(daylight.sweepHitsBetween({ azimuth: 100 }, 0, 30), false)
})

test('传感器噪声落在声明的 errLux 界内，遮挡样本照样记录但标注 covered', () => {
  const rng = makeRng(7)
  const sensor = new Sensor({ id: 's', errLux: 10 })
  for (let i = 0; i < 50; i++) {
    const rec = sensor.sample(i, 100, rng)
    assert.ok(rec.lux >= 90 && rec.lux <= 110)
  }
  sensor.setCovered(60, true)
  const coveredSample = sensor.sample(60, 100, rng)
  assert.equal(coveredSample.covered, true)
  assert.equal(sensor.latestOpenSample()?.at, 49) // 遮挡样本不能作为开放证据
  assert.deepEqual(sensor.coveredIntervals(100), [[60, 100]])
})
