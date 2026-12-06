import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createBenchServer } from '../src/server.mjs'
import { Bench } from '../src/bench.mjs'
import { buildScenario } from '../src/scenario.mjs'

async function startServer() {
  const handle = await createBenchServer(() => new Bench(buildScenario()), { port: 0 })
  const base = handle.url
  return { base, close: () => new Promise(r => handle.server.close(r)) }
}

const get = async (base, path) => (await fetch(base + path)).json()
const post = async (base, path, body) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json() }
}

test('HTTP：推进虚拟时间并返回按座位的照度、证据与下一步动作', async () => {
  const { base, close } = await startServer()
  await get(base, '/api/run?until=90')
  const state = await get(base, '/api/state')
  assert.equal(state.t, 90)
  const s2 = state.seats.find(s => s.seat === 'S2')
  assert.ok(['confirmed', 'waiting', 'violated', 'blocked'].includes(s2.state))
  assert.ok(Array.isArray(s2.nextActions) && s2.nextActions.length)
  assert.ok(s2.evidence.rows.length === 2)
  await close()
})

test('HTTP：乘客设备可提交新偏好，非法区间被拒绝', async () => {
  const { base, close } = await startServer()
  const ok = await post(base, '/api/request', {
    id: 'KX', seat: 'S1', observer: 's1page', lux: [250, 320], kind: 'reading', guardUntil: 0,
  })
  assert.equal(ok.status, 200)
  const bad = await post(base, '/api/request', { seat: 'S1', observer: 's1page', lux: [320, 250] })
  assert.equal(bad.status, 400)
  await close()
})

test('HTTP：值班员遮挡/解除测点与调灯都反映到状态', async () => {
  const { base, close } = await startServer()
  await get(base, '/api/run?until=120')
  await post(base, '/api/cover', { sensor: 's2screen', covered: true })
  let state = await get(base, '/api/state')
  assert.equal(state.sensors.find(s => s.id === 's2screen').covered, true)
  const lamp = await post(base, '/api/lamp', { lamp: 'lampA', output: 0.42 })
  assert.equal(lamp.status, 200)
  assert.equal(lamp.json.snapshot.lamps.lamps.find(l => l.id === 'lampA').output, 0.42)
  await post(base, '/api/cover', { sensor: 's2screen', covered: false })
  state = await get(base, '/api/state')
  assert.equal(state.sensors.find(s => s.id === 's2screen').covered, false)
  await close()
})

test('HTTP：驱动断连后命令推迟，重连后帧以新 boot 计数', async () => {
  const { base, close } = await startServer()
  await get(base, '/api/run?until=90')
  await post(base, '/api/driver/disconnect', { driver: 'W1' })
  let state = await get(base, '/api/state')
  assert.equal(state.drivers.find(d => d.id === 'W1').online, false)
  await get(base, '/api/tick?dt=5')
  await post(base, '/api/driver/reconnect', { driver: 'W1', bootId: 'a9' })
  state = await get(base, '/api/state')
  const w1 = state.drivers.find(d => d.id === 'W1')
  assert.equal(w1.online, true)
  assert.equal(w1.boot, 'a9')
  const frames = (await get(base, '/api/frames?device=W1&stage=hello')).frames
  assert.ok(frames.some(f => f.device === 'W1' && f.boot === 'a9' && f.stage === 'hello'))
  await close()
})

test('HTTP：仪表盘静态资源可访问', async () => {
  const { base, close } = await startServer()
  const html = await fetch(base + '/')
  assert.equal(html.headers.get('content-type').includes('text/html'), true)
  const js = await fetch(base + '/app.js')
  assert.equal(js.status, 200)
  await close()
})

test('HTTP：tick 参数校验', async () => {
  const { base, close } = await startServer()
  const bad = await fetch(base + '/api/tick?dt=9999')
  assert.equal(bad.status, 400)
  await close()
})
