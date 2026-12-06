// 命令行：
//   node src/cli.mjs scenario          跑标准长航线场景并打印关键事实
//   node src/cli.mjs replay <json路径> 载入 protocol.md 来件并对照帧
//   node src/cli.mjs serve [--port N]   启动本机 HTTP 界面与仪表盘
import { Bench } from './bench.mjs'
import { buildScenario } from './scenario.mjs'
import { scenarioFromInputs, compareFrames } from './loader.mjs'
import { createBenchServer } from './server.mjs'
import { readFile } from 'node:fs/promises'

const [cmd, arg] = process.argv.slice(2)

if (cmd === 'scenario') {
  const bench = new Bench(buildScenario())
  bench.runUntil(130)
  const snap = bench.snapshot()
  console.log(`虚拟时间 t=${snap.t}s；外部光 base=${snap.daylight.base} sweep=${JSON.stringify(snap.daylight.sweep)}`)
  for (const seat of snap.seats) {
    const ev = seat.evidence
    console.log(
      `座位 ${seat.seat}: 状态=${seat.state} 独立=${seat.independent} ` +
      `证据区间=${ev.provable ? `[${ev.lo}, ${ev.hi}] lx` : `不可证明(${ev.reason})`} ` +
      `等待=${seat.waitReasons.join('|') || '-'} 下一步=${seat.nextActions.map(a => a.action).join(',')}`
    )
  }
  console.log('最近驱动帧:', snap.frames.slice(-6).map(f => `${f.device}/${f.boot}#${f.seq}:${f.stage}`).join(' '))
  console.log(`承诺台账 ${bench.ledger.length} 条；最近一条 t=${bench.ledger.at(-1)?.at} 座位=${bench.ledger.at(-1)?.seat}`)
} else if (cmd === 'replay') {
  const file = arg ?? new URL('../data/inputs.json', import.meta.url)
  const data = JSON.parse(await readFile(file, 'utf8'))
  const scenario = scenarioFromInputs(data)
  const horizon = Math.max(200, ...data.samples.map(s => s.at), ...data.settle.map(s => s.at)) + 5
  const bench = new Bench(scenario)
  bench.runUntil(horizon)
  console.log(JSON.stringify(compareFrames(bench, scenario), null, 2))
  console.log('台架测点样本数:', Object.fromEntries(bench.sensors.map(s => [s.id, s.samples.length])))
} else if (cmd === 'serve') {
  const portArg = process.argv.indexOf('--port')
  const port = portArg > -1 ? Number(process.argv[portArg + 1]) : 8123
  const handle = await createBenchServer(() => new Bench(buildScenario()), { port })
  console.log(`客舱光照台架界面（仅本机）: ${handle.url}`)
} else {
  console.log('用法: node src/cli.mjs scenario|replay [json]|serve [--port N]')
  process.exit(1)
}
