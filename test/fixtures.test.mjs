import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bytes = name => readFile(new URL('../' + name, import.meta.url))
test('资料保留设备差异和台架记录', async () => {
  const d = JSON.parse(await bytes('data/inputs.json'))
  assert(d.fixtures[0].sources.length>1 && d.fixtures[1].sources.length===1)
  assert.notEqual(d.settle[2].boot,d.settle[3].boot)
  assert(d.samples[2].at>d.obstructions[0].at&&d.samples[2].at<d.obstructions[1].at)
  const lampIntoScreen=d.calibration.find(o=>o.id==='s2screen').influence.lampA
  assert(lampIntoScreen>d.calibration[1].errLux)
  assert(d.requests[0].guardUntil>d.requests[2].at)
})
