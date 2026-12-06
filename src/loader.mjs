// 把 protocol.md 约定的来件（data/inputs.json 同格式）转成台架场景，
// 并在运行后把资料中的 settle/samples/obstructions 与台架产生的事实并列，
// 用于演示“驱动回报”和“传感器实测”是两个独立事实。
export function scenarioFromInputs(data, { seed = 4242 } = {}) {
  const fixtures = data.fixtures
    .filter(f => f.mode === 'group' || f.mode === 'pane')
    .map((f, i) => ({
      id: f.id,
      mode: f.mode,
      bootId: `${f.id}-boot-1`,
      panes: f.sources.map((id, j) => ({
        id,
        levels: f.levels,
        clearToDark: f.clearToDark,
        darkToClear: f.darkToClear,
        azimuth: 20 + i * 8 + j * 4,
      })),
    }))
  const lampFixture = data.fixtures.find(f => f.mode === 'direct')
  const windows = new Map((data.sourceWindows ?? []).map(w => [w.source, w]))
  const lamps = (lampFixture?.sources ?? []).map(id => ({
    id,
    output: 0,
    windows: windows.has(id) ? [{ ...windows.get(id) }] : [],
  }))
  const sensors = data.calibration.map(c => ({ id: c.id, errLux: c.errLux, era: c.era ?? 'legacy' }))
  const seatOf = new Map()
  for (const req of data.requests ?? []) {
    const seat = seatOf.get(req.observer) ?? `seat-${seatOf.size + 1}`
    seatOf.set(req.observer, seat)
  }
  const seats = [...seatOf.entries()].map(([observer, id]) => ({ id, observers: [observer] }))
  const events = [
    ...(data.obstructions ?? []).map(o => ({ at: o.at, type: 'cover', sensor: o.id, covered: o.covered })),
  ]
  return {
    name: 'inputs-replay',
    seed,
    fixtures,
    lamps,
    sensors,
    calibration: data.calibration,
    seats,
    daylight: { timeline: data.daylight ?? [], beam: null },
    requests: (data.requests ?? []).map(r => ({
      id: r.id,
      at: r.at,
      seat: seatOf.get(r.observer),
      observer: r.observer,
      lux: r.lux,
      kind: r.lux[0] === 0 ? 'screen' : 'range',
      guardUntil: r.guardUntil,
    })),
    events,
    records: { settle: data.settle ?? [], samples: data.samples ?? [] },
  }
}

// 资料里的驱动帧与台架帧对照（不强制相等：资料只写测得事实）。
export function compareFrames(bench, scenario) {
  const incoming = scenario.records?.settle ?? []
  const produced = bench.drivers.flatMap(d => d.frames)
  return {
    incomingStages: countBy(incoming, 'stage'),
    producedStages: countBy(produced, 'stage'),
    bootMismatchIncoming: new Set(incoming.map(f => f.boot)).size > 1,
    note: 'received 仅表示驱动收到目标；stable 与传感器样本必须分别出现',
  }
}

function countBy(rows, key) {
  const out = {}
  for (const r of rows) out[r[key]] = (out[r[key]] ?? 0) + 1
  return out
}
